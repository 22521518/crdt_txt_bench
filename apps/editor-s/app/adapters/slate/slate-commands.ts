import React from "react";
import {
  Editor as SlateEditor,
  Element as SlateElement,
  Node as SlateNode,
  Path,
  Range as SlateRange,
  Text as SlateText,
  Transforms,
  type Descendant,
  type PathRef,
  type Point,
} from "slate";
import { HistoryEditor } from "slate-history";
import {
  ReactEditor,
  type RenderElementProps,
  type RenderLeafProps,
} from "slate-react";
import type { TextAlign } from "../richtext-transaction";
import { deserializeHTMLToSlate } from "./slate-html";
import {
  createEmptyParagraph,
  SLATE_ALIGNABLE_TYPES,
  SLATE_LIST_ITEM_TYPES,
  SLATE_LIST_TYPES,
  toSlateElementType,
  type CodeBlockElement,
  type HeadingElement,
  type ListItemElement,
  type ParagraphElement,
  type SlateCustomEditor,
  type SlateCustomElement,
  type SlateCustomText,
  type SlateElementType,
  type SlateLinkData,
  type TaskItemElement,
} from "./slate-types";

// ---------------------------------------------------------------------------
// Native Slate Editor Plugin (Structural behavior & HTML paste)
// ---------------------------------------------------------------------------

/**
 * Native Slate plugin providing idiomatic Slate editing semantics:
 * - Enter inside code-block inserts `\n`
 * - Enter inside empty list/task item exits the list; splitting task item resets `checked: false`
 * - Enter at end of heading creates a new paragraph
 * - Backspace at start of heading / code-block / blockquote / list lifts or resets to paragraph
 * - HTML paste via native `deserializeHTMLToSlate`
 * - Ensures document always has at least one block
 */
export function withRichTextSlate(editor: SlateCustomEditor): SlateCustomEditor {
  const { insertBreak, deleteBackward, insertData, normalizeNode } = editor;

  editor.insertBreak = () => {
    if (!editor.selection) {
      insertBreak();
      return;
    }

    // 1. Inside code-block: insert literal newline
    const codeBlock = SlateEditor.above(editor, {
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        (n as SlateCustomElement).type === "code-block",
    });
    if (codeBlock) {
      editor.insertText("\n");
      return;
    }

    // 2. Inside list-item / task-item: exit if empty, otherwise split item
    const listItem = SlateEditor.above(editor, {
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SLATE_LIST_ITEM_TYPES.has((n as SlateCustomElement).type),
    });
    if (listItem) {
      const [itemNode, itemPath] = listItem;
      if (SlateNode.string(itemNode).trim() === "") {
        liftSlateListItem(editor);
        return;
      }

      const itemEl = itemNode as SlateCustomElement;
      const isTask = itemEl.type === "task-item";
      Transforms.splitNodes(editor, {
        match: (n) =>
          !SlateEditor.isEditor(n) &&
          SlateElement.isElement(n) &&
          SLATE_LIST_ITEM_TYPES.has((n as SlateCustomElement).type),
        always: true,
      });

      if (isTask) {
        const nextItemPath = Path.next(itemPath);
        if (SlateEditor.hasPath(editor, nextItemPath)) {
          Transforms.setNodes(editor, { checked: false } as Partial<TaskItemElement>, {
            at: nextItemPath,
          });
        }
      }
      return;
    }

    // 3. Heading at end of block -> split into a paragraph
    const heading = SlateEditor.above(editor, {
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        (n as SlateCustomElement).type === "heading",
    });
    if (heading && SlateRange.isCollapsed(editor.selection)) {
      const [, headingPath] = heading;
      const endPoint = SlateEditor.end(editor, headingPath);
      if (
        Path.equals(editor.selection.anchor.path, endPoint.path) &&
        editor.selection.anchor.offset === endPoint.offset
      ) {
        Transforms.insertNodes(editor, createEmptyParagraph(), {
          at: Path.next(headingPath),
          select: true,
        });
        return;
      }
    }

    insertBreak();
  };

  editor.deleteBackward = (unit) => {
    if (editor.selection && SlateRange.isCollapsed(editor.selection)) {
      const block = SlateEditor.above(editor, {
        match: (n) =>
          !SlateEditor.isEditor(n) &&
          SlateElement.isElement(n) &&
          SlateEditor.isBlock(editor, n),
      });

      if (block) {
        const [blockNode, blockPath] = block;
        const start = SlateEditor.start(editor, blockPath);
        const atBlockStart =
          Path.equals(editor.selection.anchor.path, start.path) &&
          editor.selection.anchor.offset === start.offset;

        if (atBlockStart) {
          const el = blockNode as SlateCustomElement;

          // Lift out of list item
          const listItem = SlateEditor.above(editor, {
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              SLATE_LIST_ITEM_TYPES.has((n as SlateCustomElement).type),
          });
          if (listItem) {
            liftSlateListItem(editor);
            return;
          }

          // Lift out of blockquote
          const blockquote = SlateEditor.above(editor, {
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              (n as SlateCustomElement).type === "blockquote",
          });
          if (blockquote) {
            unwrapSlateBlock(editor, "blockquote");
            return;
          }

          // Convert heading / code-block back to paragraph
          if (el.type === "heading" || el.type === "code-block") {
            Transforms.setNodes(
              editor,
              { type: "paragraph" } as Partial<ParagraphElement>,
              { at: blockPath },
            );
            Transforms.unsetNodes(editor, ["level", "language"] as any, { at: blockPath });
            return;
          }
        }
      }
    }

    deleteBackward(unit);
  };

  editor.insertData = (data: DataTransfer) => {
    const html = data.getData("text/html");
    if (html) {
      const parsed = deserializeHTMLToSlate(html);
      if (parsed.length > 0) {
        Transforms.insertFragment(editor, parsed);
        return;
      }
    }
    insertData(data);
  };

  editor.normalizeNode = (entry) => {
    const [node, path] = entry;

    // Ensure root editor always has at least one block
    if (SlateEditor.isEditor(node)) {
      if (node.children.length === 0) {
        Transforms.insertNodes(editor, createEmptyParagraph(), { at: [0] });
        return;
      }
    }

    // Ensure non-empty lists and remove orphaned empty list containers
    if (SlateElement.isElement(node)) {
      const el = node as SlateCustomElement;
      if (SLATE_LIST_TYPES.has(el.type) && el.children.length === 0) {
        Transforms.removeNodes(editor, { at: path });
        return;
      }
      if (el.type === "blockquote" && el.children.length === 0) {
        Transforms.removeNodes(editor, { at: path });
        return;
      }
    }

    normalizeNode(entry);
  };

  return editor;
}

// ---------------------------------------------------------------------------
// Native Slate Renderers (Element & Leaf)
// ---------------------------------------------------------------------------

export function createNativeSlateRenderers(editor: SlateCustomEditor) {
  const renderElement = (props: RenderElementProps): React.ReactElement => {
    const { attributes, children } = props;
    const element = props.element as SlateCustomElement;

    switch (element.type) {
      case "heading": {
        const level = Math.min(6, Math.max(1, element.level || 1));
        const style = element.align ? { textAlign: element.align } : undefined;
        return React.createElement(`h${level}`, { ...attributes, style }, children);
      }

      case "blockquote":
        return React.createElement("blockquote", attributes, children);

      case "code-block":
        return React.createElement(
          "pre",
          attributes,
          React.createElement(
            "code",
            element.language ? { className: `language-${element.language}` } : null,
            children,
          ),
        );

      case "bulleted-list":
        return React.createElement("ul", attributes, children);

      case "numbered-list":
        return React.createElement("ol", attributes, children);

      case "task-list":
        return React.createElement("ul", { ...attributes, "data-type": "taskList" }, children);

      case "list-item":
        return React.createElement("li", attributes, children);

      case "task-item": {
        const checked = Boolean(element.checked);
        const onCheckboxChange = (event: React.ChangeEvent<HTMLInputElement>) => {
          try {
            const path = ReactEditor.findPath(editor, props.element);
            Transforms.setNodes(
              editor,
              { checked: event.target.checked } as Partial<TaskItemElement>,
              { at: path },
            );
          } catch {
            // Element might have unmounted
          }
        };

        return React.createElement(
          "li",
          {
            ...attributes,
            "data-type": "taskItem",
            "data-checked": String(checked),
          },
          React.createElement(
            "label",
            { contentEditable: false },
            React.createElement("input", {
              type: "checkbox",
              checked,
              onChange: onCheckboxChange,
            }),
            React.createElement("span"),
          ),
          React.createElement("div", null, children),
        );
      }

      case "paragraph":
      default: {
        const align = "align" in element ? element.align : undefined;
        const style = align ? { textAlign: align } : undefined;
        return React.createElement("p", { ...attributes, style }, children);
      }
    }
  };

  const renderLeaf = (props: RenderLeafProps): React.ReactElement => {
    const leaf = props.leaf as SlateCustomText;
    let content: React.ReactNode = props.children;

    if (leaf.code) content = React.createElement("code", null, content);
    if (leaf.bold) content = React.createElement("strong", null, content);
    if (leaf.italic) content = React.createElement("em", null, content);
    if (leaf.underline) content = React.createElement("u", null, content);
    if (leaf.strike) content = React.createElement("s", null, content);
    if (leaf.superscript) content = React.createElement("sup", null, content);
    if (leaf.subscript) content = React.createElement("sub", null, content);
    if (leaf.highlight) {
      content = React.createElement(
        "mark",
        {
          "data-color": leaf.highlight,
          style: { backgroundColor: leaf.highlight, color: "inherit" },
        },
        content,
      );
    }
    if (leaf.link?.href) {
      content = React.createElement(
        "a",
        {
          href: leaf.link.href,
          target: leaf.link.target ?? "_blank",
          rel: leaf.link.rel ?? "noopener noreferrer nofollow",
          className: leaf.link.class ?? undefined,
        },
        content,
      );
    }

    return React.createElement("span", props.attributes, content);
  };

  return { renderElement, renderLeaf };
}

// ---------------------------------------------------------------------------
// Native Slate Keyboard Shortcuts
// ---------------------------------------------------------------------------

export function createNativeSlateKeyDownHandler(
  editor: SlateCustomEditor,
  onAfterCommand?: () => void,
) {
  return (event: React.KeyboardEvent<HTMLElement>) => {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();

    // Tab / Shift-Tab inside lists
    if (event.key === "Tab") {
      const inList = isSlateBlockActive(editor, "bulleted-list") ||
        isSlateBlockActive(editor, "numbered-list") ||
        isSlateBlockActive(editor, "task-list");
      if (inList) {
        event.preventDefault();
        if (event.shiftKey) {
          liftSlateListItem(editor);
        } else {
          sinkSlateListItem(editor);
        }
        onAfterCommand?.();
        return;
      }
    }

    if (!mod) return;

    // History: Mod+Z / Mod+Shift+Z / Mod+Y
    if (key === "z" && !event.altKey) {
      event.preventDefault();
      if (event.shiftKey) {
        HistoryEditor.redo(editor);
      } else {
        HistoryEditor.undo(editor);
      }
      onAfterCommand?.();
      return;
    }
    if (key === "y" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      HistoryEditor.redo(editor);
      onAfterCommand?.();
      return;
    }

    // Inline marks
    if (!event.shiftKey && !event.altKey) {
      if (key === "b") {
        event.preventDefault();
        toggleSlateMark(editor, "bold");
        onAfterCommand?.();
        return;
      }
      if (key === "i") {
        event.preventDefault();
        toggleSlateMark(editor, "italic");
        onAfterCommand?.();
        return;
      }
      if (key === "u") {
        event.preventDefault();
        toggleSlateMark(editor, "underline");
        onAfterCommand?.();
        return;
      }
      if (key === "e") {
        event.preventDefault();
        toggleSlateMark(editor, "code");
        onAfterCommand?.();
        return;
      }
      if (key === ".") {
        event.preventDefault();
        toggleSlateMark(editor, "superscript");
        onAfterCommand?.();
        return;
      }
      if (key === ",") {
        event.preventDefault();
        toggleSlateMark(editor, "subscript");
        onAfterCommand?.();
        return;
      }
    }

    if (event.shiftKey && !event.altKey) {
      if (key === "s") {
        event.preventDefault();
        toggleSlateMark(editor, "strike");
        onAfterCommand?.();
        return;
      }
      if (key === "b") {
        event.preventDefault();
        if (isSlateBlockActive(editor, "blockquote")) {
          unwrapSlateBlock(editor, "blockquote");
        } else {
          wrapSlateBlock(editor, "blockquote");
        }
        onAfterCommand?.();
        return;
      }
      if (key === "8") {
        event.preventDefault();
        toggleSlateList(editor, "bulleted-list");
        onAfterCommand?.();
        return;
      }
      if (key === "7") {
        event.preventDefault();
        toggleSlateList(editor, "numbered-list");
        onAfterCommand?.();
        return;
      }
      if (key === "9") {
        event.preventDefault();
        toggleSlateList(editor, "task-list");
        onAfterCommand?.();
        return;
      }
      if (key === "l" || key === "e" || key === "r" || key === "j") {
        event.preventDefault();
        const alignMap: Record<string, TextAlign> = {
          l: "left",
          e: "center",
          r: "right",
          j: "justify",
        };
        setSlateTextAlign(editor, alignMap[key]);
        onAfterCommand?.();
        return;
      }
    }

    // Headings: Mod+Alt+1..6 & CodeBlock: Mod+Alt+C
    if (event.altKey && !event.shiftKey) {
      if (/^[1-6]$/.test(key)) {
        event.preventDefault();
        const level = Number(key) as 1 | 2 | 3 | 4 | 5 | 6;
        if (isSlateBlockActive(editor, "heading", { level })) {
          setSlateTextBlockType(editor, "paragraph");
        } else {
          setSlateTextBlockType(editor, "heading", { level });
        }
        onAfterCommand?.();
        return;
      }
      if (key === "c") {
        event.preventDefault();
        if (isSlateBlockActive(editor, "code-block")) {
          setSlateTextBlockType(editor, "paragraph");
        } else {
          setSlateTextBlockType(editor, "code-block");
        }
        onAfterCommand?.();
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Native Slate Query & Command Helpers
// ---------------------------------------------------------------------------

export function isSlateMarkActive(
  editor: SlateCustomEditor,
  markName: string,
  attributes?: Record<string, any>,
): boolean {
  if (!editor.selection) return false;
  const marks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
  const val = marks[markName];
  if (!val) return false;

  if (!attributes || Object.keys(attributes).length === 0) {
    return true;
  }

  if (markName === "highlight" && "color" in attributes) {
    return val === attributes.color;
  }

  if (markName === "link" && typeof val === "object" && val !== null) {
    return Object.entries(attributes).every(([k, v]) => val[k] === v);
  }

  return true;
}

export function isSlateBlockActive(
  editor: SlateCustomEditor,
  slateType: SlateElementType,
  attributes?: Record<string, any>,
): boolean {
  if (!editor.selection) return false;

  const [match] = SlateEditor.nodes(editor, {
    at: SlateEditor.unhangRange(editor, editor.selection),
    match: (n) => {
      if (SlateEditor.isEditor(n) || !SlateElement.isElement(n)) return false;
      const el = n as SlateCustomElement;
      if (el.type !== slateType) return false;
      if (attributes && Object.keys(attributes).length > 0) {
        if ("level" in attributes && el.type === "heading") {
          if (el.level !== attributes.level) return false;
        }
        if ("textAlign" in attributes && (el.type === "paragraph" || el.type === "heading")) {
          const effectiveAlign = el.align ?? "left";
          if (effectiveAlign !== attributes.textAlign) return false;
        }
        if ("checked" in attributes && el.type === "task-item") {
          if (el.checked !== attributes.checked) return false;
        }
      }
      return true;
    },
  });

  return Boolean(match);
}

export function isSlateTextAlignActive(
  editor: SlateCustomEditor,
  align: TextAlign,
): boolean {
  if (!editor.selection) return false;
  const [match] = SlateEditor.nodes(editor, {
    at: SlateEditor.unhangRange(editor, editor.selection),
    match: (n) => {
      if (SlateEditor.isEditor(n) || !SlateElement.isElement(n)) return false;
      const el = n as SlateCustomElement;
      if (!SLATE_ALIGNABLE_TYPES.has(el.type)) return false;
      const currentAlign = ("align" in el ? el.align : undefined) ?? "left";
      return currentAlign === align;
    },
  });
  return Boolean(match);
}

export function isSlateFeatureActive(
  editor: SlateCustomEditor,
  name: string | null,
  attributes?: Record<string, any>,
): boolean {
  if (!editor.selection) return false;

  if (!name) {
    if (attributes && "textAlign" in attributes && attributes.textAlign) {
      return isSlateTextAlignActive(editor, attributes.textAlign as TextAlign);
    }
    return false;
  }

  const slateType = toSlateElementType(name);
  if (slateType) {
    return isSlateBlockActive(editor, slateType, attributes);
  }

  return isSlateMarkActive(editor, name, attributes);
}

export function canSetSlateMark(editor: SlateCustomEditor, markName: string): boolean {
  if (!editor.selection) return false;
  // Inline marks are disabled inside code blocks
  if (isSlateBlockActive(editor, "code-block")) return false;
  // Inline code excludes other marks when active (except toggling code itself off)
  if (markName !== "code" && isSlateMarkActive(editor, "code")) return false;
  return true;
}

export function addSlateMark(
  editor: SlateCustomEditor,
  name: string,
  attributes?: Record<string, any>,
): void {
  if (!editor.selection) return;

  if (name === "code") {
    for (const other of ["bold", "italic", "underline", "strike", "superscript", "subscript", "highlight", "link"]) {
      SlateEditor.removeMark(editor, other);
    }
    SlateEditor.addMark(editor, "code", true);
    return;
  }

  // Applying another mark removes inline code
  if (isSlateMarkActive(editor, "code")) {
    SlateEditor.removeMark(editor, "code");
  }

  if (name === "highlight") {
    const color =
      attributes?.color ??
      (typeof attributes === "string" ? attributes : "var(--tt-color-highlight-yellow)");
    SlateEditor.addMark(editor, "highlight", color);
    return;
  }

  if (name === "link") {
    const href = attributes?.href;
    if (!href) return;
    const linkData: SlateLinkData = {
      href,
      target: attributes?.target ?? "_blank",
      rel: attributes?.rel ?? "noopener noreferrer nofollow",
      class: attributes?.class ?? null,
    };
    SlateEditor.addMark(editor, "link", linkData);
    return;
  }

  if (name === "superscript") {
    SlateEditor.removeMark(editor, "subscript");
  } else if (name === "subscript") {
    SlateEditor.removeMark(editor, "superscript");
  }

  SlateEditor.addMark(editor, name, true);
}

export function toggleSlateMark(
  editor: SlateCustomEditor,
  name: string,
  attributes?: Record<string, any>,
  options?: { extendEmptyMarkRange?: boolean },
): void {
  if (!editor.selection) return;

  if (isSlateMarkActive(editor, name, attributes)) {
    if (options?.extendEmptyMarkRange && SlateRange.isCollapsed(editor.selection)) {
      extendSlateSelectionToMarkRange(editor, name);
    }
    SlateEditor.removeMark(editor, name);
  } else {
    addSlateMark(editor, name, attributes);
  }
}

export function extendSlateSelectionToMarkRange(
  editor: SlateCustomEditor,
  markName: string,
): void {
  if (!editor.selection || !SlateRange.isCollapsed(editor.selection)) return;

  const anchor = editor.selection.anchor;
  const blockEntry = SlateEditor.above(editor, {
    at: anchor,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      SlateEditor.isBlock(editor, n),
  });
  if (!blockEntry) return;

  const [, blockPath] = blockEntry;
  const textLeaves = Array.from(
    SlateEditor.nodes(editor, { at: blockPath, match: (n) => SlateText.isText(n) }),
  );
  const currentIdx = textLeaves.findIndex(([, p]) => Path.equals(p, anchor.path));
  if (currentIdx === -1) return;

  const currentLeaf = textLeaves[currentIdx][0] as Record<string, any>;
  if (!currentLeaf[markName]) return;

  let startIdx = currentIdx;
  while (startIdx > 0 && Boolean((textLeaves[startIdx - 1][0] as Record<string, any>)[markName])) {
    startIdx--;
  }

  let endIdx = currentIdx;
  while (
    endIdx < textLeaves.length - 1 &&
    Boolean((textLeaves[endIdx + 1][0] as Record<string, any>)[markName])
  ) {
    endIdx++;
  }

  const startPoint: Point = { path: textLeaves[startIdx][1], offset: 0 };
  const endLeaf = textLeaves[endIdx][0] as SlateText;
  const endPoint: Point = { path: textLeaves[endIdx][1], offset: endLeaf.text.length };
  Transforms.select(editor, { anchor: startPoint, focus: endPoint });
}

export function setSlateTextBlockType(
  editor: SlateCustomEditor,
  slateType: "paragraph" | "heading" | "code-block",
  attributes: Record<string, any> = {},
  disableCopyAttrib: boolean = false,
): boolean {
  if (!editor.selection) return false;

  const entries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) => {
        if (SlateEditor.isEditor(n) || !SlateElement.isElement(n)) return false;
        const el = n as SlateCustomElement;
        return (
          SlateEditor.isBlock(editor, n) &&
          !SLATE_LIST_TYPES.has(el.type) &&
          !SLATE_LIST_ITEM_TYPES.has(el.type) &&
          el.type !== "blockquote"
        );
      },
      mode: "lowest",
    }),
  );

  if (entries.length === 0) return false;

  SlateEditor.withoutNormalizing(editor, () => {
    for (const [node, path] of entries) {
      const prevEl = node as SlateCustomElement;
      const prevAlign =
        !disableCopyAttrib && (prevEl.type === "paragraph" || prevEl.type === "heading")
          ? prevEl.align
          : undefined;

      if (slateType === "heading") {
        const level = Math.min(6, Math.max(1, Number(attributes.level ?? 1))) as HeadingElement["level"];
        const align = (attributes.textAlign ?? prevAlign) as TextAlign | undefined;
        Transforms.unsetNodes(editor, ["language"] as any, { at: path });
        Transforms.setNodes(
          editor,
          {
            type: "heading",
            level,
            ...(align ? { align } : {}),
          } as Partial<HeadingElement>,
          { at: path },
        );
        if (!align) {
          Transforms.unsetNodes(editor, ["align"] as any, { at: path });
        }
      } else if (slateType === "code-block") {
        Transforms.unsetNodes(editor, ["level", "align"] as any, { at: path });
        Transforms.setNodes(
          editor,
          {
            type: "code-block",
            language: attributes.language ?? null,
          } as Partial<CodeBlockElement>,
          { at: path },
        );
      } else {
        const align = (attributes.textAlign ?? prevAlign) as TextAlign | undefined;
        Transforms.unsetNodes(editor, ["level", "language"] as any, { at: path });
        Transforms.setNodes(
          editor,
          {
            type: "paragraph",
            ...(align ? { align } : {}),
          } as Partial<ParagraphElement>,
          { at: path },
        );
        if (!align) {
          Transforms.unsetNodes(editor, ["align"] as any, { at: path });
        }
      }
    }
  });

  return true;
}

export function wrapSlateBlock(editor: SlateCustomEditor, wrapperType: "blockquote"): boolean {
  if (!editor.selection) return false;
  if (isSlateBlockActive(editor, wrapperType)) return true;

  Transforms.wrapNodes(
    editor,
    { type: wrapperType, children: [] } as SlateCustomElement,
    {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SlateEditor.isBlock(editor, n) &&
        (n as SlateCustomElement).type !== wrapperType,
      mode: "highest",
    },
  );
  return true;
}

export function unwrapSlateBlock(editor: SlateCustomEditor, wrapperType: SlateElementType): boolean {
  if (!editor.selection) return false;
  if (!isSlateBlockActive(editor, wrapperType)) return false;

  Transforms.unwrapNodes(editor, {
    at: editor.selection,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      (n as SlateCustomElement).type === wrapperType,
    split: true,
  });
  return true;
}

export function liftSlateListItem(editor: SlateCustomEditor): boolean {
  if (!editor.selection) return false;

  const itemEntries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SLATE_LIST_ITEM_TYPES.has((n as SlateCustomElement).type),
      mode: "lowest",
    }),
  );

  if (itemEntries.length === 0) return false;

  const itemRefs: PathRef[] = itemEntries.map(([, path]) => SlateEditor.pathRef(editor, path));

  SlateEditor.withoutNormalizing(editor, () => {
    for (const ref of itemRefs) {
      const currentPath = ref.unref();
      if (!currentPath || currentPath.length < 2) continue;

      const listPath = Path.parent(currentPath);
      const isNestedInsideItem =
        listPath.length >= 2 &&
        (() => {
          const grandParent = SlateEditor.parent(editor, listPath)[0];
          return (
            !SlateEditor.isEditor(grandParent) &&
            SlateElement.isElement(grandParent) &&
            SLATE_LIST_ITEM_TYPES.has((grandParent as SlateCustomElement).type)
          );
        })();

      Transforms.liftNodes(editor, { at: currentPath });

      if (!isNestedInsideItem) {
        const liftedItemRefs = Array.from(
          SlateEditor.nodes(editor, {
            at: editor.selection ?? undefined,
            match: (n, p) =>
              p.length === 1 &&
              SlateElement.isElement(n) &&
              SLATE_LIST_ITEM_TYPES.has((n as SlateCustomElement).type),
          }),
        ).map(([, p]) => SlateEditor.pathRef(editor, p));

        for (const liftedRef of liftedItemRefs) {
          const unwrapPath = liftedRef.unref();
          if (unwrapPath) {
            Transforms.unwrapNodes(editor, { at: unwrapPath });
          }
        }
      }
    }
  });

  return true;
}

export function sinkSlateListItem(editor: SlateCustomEditor): boolean {
  if (!editor.selection) return false;
  const itemEntry = SlateEditor.above(editor, {
    at: editor.selection,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      SLATE_LIST_ITEM_TYPES.has((n as SlateCustomElement).type),
  });
  if (!itemEntry) return false;

  const [itemNode, itemPath] = itemEntry;
  const itemIndex = itemPath[itemPath.length - 1];
  if (itemIndex === 0) return false;

  const prevSiblingPath = Path.previous(itemPath);
  const [parentList] = SlateEditor.parent(editor, itemPath);
  const listEl = parentList as SlateCustomElement;
  const prevSibling = SlateEditor.node(editor, prevSiblingPath)[0] as SlateCustomElement;

  const existingNestedListIdx = prevSibling.children.findIndex(
    (child) => SlateElement.isElement(child) && (child as SlateCustomElement).type === listEl.type,
  );

  SlateEditor.withoutNormalizing(editor, () => {
    if (existingNestedListIdx !== -1) {
      const targetList = prevSibling.children[existingNestedListIdx] as SlateCustomElement;
      const targetPath = [...prevSiblingPath, existingNestedListIdx, targetList.children.length];
      Transforms.moveNodes(editor, { at: itemPath, to: targetPath });
    } else {
      const insertAt = [...prevSiblingPath, prevSibling.children.length];
      Transforms.insertNodes(
        editor,
        {
          type: listEl.type,
          children: [itemNode],
        } as SlateCustomElement,
        { at: insertAt },
      );
      Transforms.removeNodes(editor, { at: Path.next(prevSiblingPath) });
    }
  });

  return true;
}

export function toggleSlateList(
  editor: SlateCustomEditor,
  listType: "bulleted-list" | "numbered-list" | "task-list",
): boolean {
  if (!editor.selection) return false;

  const itemType: "list-item" | "task-item" =
    listType === "task-list" ? "task-item" : "list-item";

  const parentListEntry = SlateEditor.above(editor, {
    at: editor.selection,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      SLATE_LIST_TYPES.has((n as SlateCustomElement).type),
  });

  if (parentListEntry) {
    const [listNode, listPath] = parentListEntry;
    const currentListType = (listNode as SlateCustomElement).type;

    if (currentListType === listType) {
      return liftSlateListItem(editor);
    }

    // Convert existing list container & items to target list family
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.setNodes(editor, { type: listType } as Partial<SlateCustomElement>, {
        at: listPath,
      });

      const children = (listNode as SlateCustomElement).children;
      for (let i = 0; i < children.length; i++) {
        const childPath = [...listPath, i];
        const child = children[i];
        if (SlateElement.isElement(child)) {
          if (itemType === "task-item") {
            Transforms.setNodes(
              editor,
              { type: "task-item", checked: false } as Partial<TaskItemElement>,
              { at: childPath },
            );
          } else {
            Transforms.setNodes(editor, { type: "list-item" } as Partial<ListItemElement>, {
              at: childPath,
            });
            Transforms.unsetNodes(editor, ["checked"] as any, { at: childPath });
          }
        }
      }
    });
    return true;
  }

  // Wrap selected lowest textblocks into list items inside a list container
  const blockEntries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) => {
        if (SlateEditor.isEditor(n) || !SlateElement.isElement(n)) return false;
        const el = n as SlateCustomElement;
        return (
          SlateEditor.isBlock(editor, n) &&
          !SLATE_LIST_TYPES.has(el.type) &&
          !SLATE_LIST_ITEM_TYPES.has(el.type)
        );
      },
      mode: "lowest",
    }),
  );

  if (blockEntries.length === 0) return false;

  const blockRefs = blockEntries.map(([, path]) => SlateEditor.pathRef(editor, path));

  SlateEditor.withoutNormalizing(editor, () => {
    const itemPaths: Path[] = [];

    for (const ref of blockRefs) {
      const path = ref.unref();
      if (!path) continue;
      const [node] = SlateEditor.node(editor, path);
      const el = node as SlateCustomElement;

      if (el.type !== "paragraph") {
        Transforms.unsetNodes(editor, ["level", "language"] as any, { at: path });
        Transforms.setNodes(editor, { type: "paragraph" } as Partial<ParagraphElement>, {
          at: path,
        });
      }

      const itemShell: SlateCustomElement =
        itemType === "task-item"
          ? { type: "task-item", checked: false, children: [] }
          : { type: "list-item", children: [] };

      Transforms.wrapNodes(editor, itemShell, { at: path });
      itemPaths.push(path);
    }

    if (itemPaths.length > 0) {
      const wrapRange = {
        anchor: SlateEditor.start(editor, itemPaths[0]),
        focus: SlateEditor.end(editor, itemPaths[itemPaths.length - 1]),
      };

      Transforms.wrapNodes(
        editor,
        { type: listType, children: [] } as SlateCustomElement,
        {
          at: wrapRange,
          match: (n) =>
            !SlateEditor.isEditor(n) &&
            SlateElement.isElement(n) &&
            (n as SlateCustomElement).type === itemType,
          mode: "highest",
        },
      );
    }
  });

  return true;
}

export function clearSlateBlocks(editor: SlateCustomEditor): boolean {
  if (!editor.selection) return false;
  SlateEditor.withoutNormalizing(editor, () => {
    liftSlateListItem(editor);
    unwrapSlateBlock(editor, "blockquote");
    setSlateTextBlockType(editor, "paragraph", {}, true);
  });
  return true;
}

export function canSetSlateTextAlign(editor: SlateCustomEditor, align: TextAlign): boolean {
  if (!editor.selection) return false;
  const valid: TextAlign[] = ["left", "center", "right", "justify"];
  if (!valid.includes(align)) return false;

  const [match] = SlateEditor.nodes(editor, {
    at: editor.selection,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      SLATE_ALIGNABLE_TYPES.has((n as SlateCustomElement).type),
  });
  return Boolean(match);
}

export function setSlateTextAlign(editor: SlateCustomEditor, align: TextAlign): boolean {
  if (!canSetSlateTextAlign(editor, align) || !editor.selection) return false;

  const entries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SLATE_ALIGNABLE_TYPES.has((n as SlateCustomElement).type),
    }),
  );

  SlateEditor.withoutNormalizing(editor, () => {
    for (const [, path] of entries) {
      Transforms.setNodes(editor, { align } as Partial<ParagraphElement | HeadingElement>, { at: path });
    }
  });

  return true;
}

export function replaceSlateDocument(editor: SlateCustomEditor, nextNodes: Descendant[]): void {
  const safeNodes = nextNodes.length > 0 ? nextNodes : [createEmptyParagraph()];

  SlateEditor.withoutNormalizing(editor, () => {
    if (editor.selection) {
      Transforms.deselect(editor);
    }
    for (let i = editor.children.length - 1; i >= 0; i--) {
      Transforms.removeNodes(editor, { at: [i] });
    }
    Transforms.insertNodes(editor, safeNodes, { at: [0] });
    Transforms.select(editor, SlateEditor.start(editor, [0]));
  });
}
