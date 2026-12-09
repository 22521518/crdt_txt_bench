import type React from "react";
import type { Schema } from "prosemirror-model";
import {
  Editor as SlateEditor,
  Element as SlateElement,
  Operation,
  Path,
  Range as SlateRange,
  Text as SlateText,
  Transforms,
  type Descendant,
  type PathRef,
} from "slate";
import {
  callOrReturn,
  getDefaultExtensions,
  getExtensionField,
  getProsemirrorPropsFromTiptapLegacy,
  getSplittableMarks,
  splitExtensions,
  type Extensions,
} from "../_tiptaps";
import type { TextAlign } from "../richtext-transaction";
import {
  htmlToSlateNodes,
  withProseMirrorSchema,
  type ProseMirrorMappedElement,
  type ProseMirrorMappedText,
} from "./_prosemirror";

export const LIST_TYPE_NAMES = new Set(["bulletList", "orderedList", "taskList"]);
export const LIST_ITEM_TYPE_NAMES = new Set(["listItem", "taskItem"]);

export interface SlateHistoryBatch {
  operations: Operation[];
  selectionBefore: SlateRange | null;
}

export interface HistorySlateEditor extends SlateEditor {
  history: {
    undos: SlateHistoryBatch[];
    redos: SlateHistoryBatch[];
  };
  undo: () => boolean;
  redo: () => boolean;
  canUndo: () => boolean;
  canRedo: () => boolean;
}

export interface SlateTiptapBridgeConfig {
  schema: Schema;
  extensions: Extensions;
  supportedExtensions: string[];
  textAlignTypes: string[];
  splittableMarks: string[];
  hasTypography: boolean;
}

export interface SlateTiptapEditor extends HistorySlateEditor {
  schema: Schema;
  tiptapConfig: SlateTiptapBridgeConfig;
}

/**
 * Extracts resolved ProseMirror `Schema` and Tiptap extension capabilities
 * from `app/adapters/_tiptaps.ts` so Slate mirrors the exact Tiptap feature set.
 */
export function resolveSlateTiptapConfig(
  extensions: Extensions = getDefaultExtensions(),
  disableCollaboration: boolean = false,
): SlateTiptapBridgeConfig {
  const { schema } = getProsemirrorPropsFromTiptapLegacy(disableCollaboration);
  const { baseExtensions, nodeExtensions, markExtensions } = splitExtensions(extensions);

  const textAlignExt = baseExtensions.find((ext) => ext.name === "textAlign");
  const textAlignTypes: string[] = Array.isArray((textAlignExt?.options as any)?.types)
    ? (textAlignExt!.options as any).types
    : ["heading", "paragraph"];

  const splittableMarks = getSplittableMarks(extensions).map((m) => m.name);
  const hasTypography = baseExtensions.some((ext) => ext.name === "typography");

  const supportedExtensions = Array.from(
    new Set([
      ...baseExtensions.map((e) => e.name),
      ...nodeExtensions.map((e) => e.name),
      ...markExtensions.map((e) => e.name),
      ...Object.keys(schema.nodes),
      ...Object.keys(schema.marks),
    ]),
  );

  // Also include keepOnSplit marks declared on StarterKit-bundled marks via schema/defaults
  for (const markName of ["bold", "italic", "strike", "underline", "highlight", "subscript", "superscript"]) {
    if (schema.marks[markName] && !splittableMarks.includes(markName)) {
      splittableMarks.push(markName);
    }
  }

  return {
    schema,
    extensions,
    supportedExtensions,
    textAlignTypes,
    splittableMarks,
    hasTypography,
  };
}

/**
 * Checks whether a Tiptap extension is marked as a list in `getDefaultExtensions()`
 * (plus schema list names).
 */
export function isSlateListType(typeName: string, extensions: Extensions = getDefaultExtensions()): boolean {
  if (LIST_TYPE_NAMES.has(typeName)) return true;
  const nodeExt = splitExtensions(extensions).nodeExtensions.find((n) => n.name === typeName);
  if (!nodeExt) return false;
  const group = callOrReturn(
    getExtensionField(nodeExt, "group" as any, {
      name: nodeExt.name,
      options: nodeExt.options,
      storage: nodeExt.storage,
    }),
  );
  return typeof group === "string" && group.split(" ").includes("list");
}

/**
 * Lightweight Slate history plugin (replaces `slate-history` using built-in `Operation.inverse`)
 * mirroring ProseMirror's `history()` plugin with 500ms typing grouping.
 */
export function withSlateHistory<T extends SlateEditor>(editor: T): T & HistorySlateEditor {
  const historyEditor = editor as T & HistorySlateEditor;
  const { apply } = historyEditor;

  historyEditor.history = { undos: [], redos: [] };
  let isApplyingHistory = false;
  let lastSavedAt = 0;
  let selectionBeforeBatch: SlateRange | null = null;

  historyEditor.apply = (op: Operation) => {
    if (!isApplyingHistory) {
      if (op.type === "set_selection") {
        // Track pre-edit selection for the next content operation
        if (historyEditor.operations.length === 0) {
          selectionBeforeBatch = historyEditor.selection;
        }
      } else {
        const now = Date.now();
        const prevBatch = historyEditor.history.undos[historyEditor.history.undos.length - 1];
        const isTextEdit = op.type === "insert_text" || op.type === "remove_text";
        const canMerge =
          Boolean(prevBatch) &&
          isTextEdit &&
          now - lastSavedAt < 500 &&
          prevBatch.operations.every((prevOp) => prevOp.type === op.type && Path.equals(prevOp.path, op.path));

        if (canMerge && prevBatch) {
          prevBatch.operations.push(op);
        } else {
          historyEditor.history.undos.push({
            operations: [op],
            selectionBefore: selectionBeforeBatch ?? historyEditor.selection,
          });
          if (historyEditor.history.undos.length > 100) {
            historyEditor.history.undos.shift();
          }
        }

        historyEditor.history.redos = [];
        lastSavedAt = now;
        selectionBeforeBatch = null;
      }
    }

    apply(op);
  };

  historyEditor.canUndo = () => historyEditor.history.undos.length > 0;
  historyEditor.canRedo = () => historyEditor.history.redos.length > 0;

  historyEditor.undo = () => {
    const batch = historyEditor.history.undos.pop();
    if (!batch) return false;

    isApplyingHistory = true;
    try {
      SlateEditor.withoutNormalizing(historyEditor, () => {
        for (let i = batch.operations.length - 1; i >= 0; i--) {
          historyEditor.apply(Operation.inverse(batch.operations[i]));
        }
        if (batch.selectionBefore) {
          Transforms.select(historyEditor, batch.selectionBefore);
        }
      });
      historyEditor.history.redos.push(batch);
      return true;
    } finally {
      isApplyingHistory = false;
    }
  };

  historyEditor.redo = () => {
    const batch = historyEditor.history.redos.pop();
    if (!batch) return false;

    isApplyingHistory = true;
    try {
      SlateEditor.withoutNormalizing(historyEditor, () => {
        for (const op of batch.operations) {
          historyEditor.apply(op);
        }
      });
      historyEditor.history.undos.push(batch);
      return true;
    } finally {
      isApplyingHistory = false;
    }
  };

  return historyEditor;
}

// ---------------------------------------------------------------------------
// Typography & Markdown Input Rules (adapted from @tiptap/starter-kit & @tiptap/extension-typography)
// ---------------------------------------------------------------------------

const TYPOGRAPHY_REPLACEMENTS: Array<[RegExp, string]> = [
  [/--$/, "—"],
  [/\.\.\.$/, "…"],
  [/\(c\)$/i, "©"],
  [/\(r\)$/i, "®"],
  [/\(tm\)$/i, "™"],
  [/!=$/, "≠"],
  [/<=$/, "≤"],
  [/>=$/, "≥"],
  [/->$/, "→"],
  [/<-$/, "←"],
  [/<<$/, "«"],
  [/>>$/, "»"],
  [/\+-$/, "±"],
  [/1\/2$/, "½"],
  [/1\/4$/, "¼"],
  [/3\/4$/, "¾"],
];

function tryApplyBlockInputRule(editor: SlateEditor, beforeText: string, blockPath: Path): boolean {
  const headingMatch = /^(#{1,6})\s$/.exec(beforeText);
  if (headingMatch) {
    const level = headingMatch[1].length;
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.delete(editor, {
        at: {
          anchor: SlateEditor.start(editor, blockPath),
          focus: SlateEditor.end(editor, blockPath),
        },
      });
      Transforms.setNodes(
        editor,
        { type: "heading", attrs: { level } } as any,
        { at: blockPath },
      );
    });
    return true;
  }

  if (beforeText === "> ") {
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.delete(editor, {
        at: {
          anchor: SlateEditor.start(editor, blockPath),
          focus: SlateEditor.end(editor, blockPath),
        },
      });
      wrapSlateInBlock(editor, "blockquote");
    });
    return true;
  }

  if (beforeText === "- " || beforeText === "* ") {
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.delete(editor, {
        at: {
          anchor: SlateEditor.start(editor, blockPath),
          focus: SlateEditor.end(editor, blockPath),
        },
      });
      toggleSlateList(editor, "bulletList", "listItem");
    });
    return true;
  }

  if (/^1\.\s$/.test(beforeText)) {
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.delete(editor, {
        at: {
          anchor: SlateEditor.start(editor, blockPath),
          focus: SlateEditor.end(editor, blockPath),
        },
      });
      toggleSlateList(editor, "orderedList", "listItem");
    });
    return true;
  }

  const taskMatch = /^\[( |x|X)\]\s$/.exec(beforeText);
  if (taskMatch) {
    const checked = taskMatch[1].toLowerCase() === "x";
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.delete(editor, {
        at: {
          anchor: SlateEditor.start(editor, blockPath),
          focus: SlateEditor.end(editor, blockPath),
        },
      });
      toggleSlateList(editor, "taskList", "taskItem", undefined, { checked });
    });
    return true;
  }

  if (beforeText === "```") {
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.delete(editor, {
        at: {
          anchor: SlateEditor.start(editor, blockPath),
          focus: SlateEditor.end(editor, blockPath),
        },
      });
      Transforms.setNodes(editor, { type: "codeBlock" } as any, { at: blockPath });
    });
    return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Shared Block / List / TextAlign Structural Helpers
// ---------------------------------------------------------------------------

export function setSlateNodeType(
  editor: SlateEditor,
  typeName: string,
  attributes: Record<string, any> = {},
  disableCopyAttrib: boolean = false,
): boolean {
  if (!editor.selection) return false;

  const entries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SlateEditor.isBlock(editor, n) &&
        !LIST_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type) &&
        !LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type) &&
        (n as unknown as ProseMirrorMappedElement).type !== "blockquote",
      mode: "lowest",
    }),
  );

  if (entries.length === 0) return false;

  SlateEditor.withoutNormalizing(editor, () => {
    for (const [node, path] of entries) {
      const prevAttrs = disableCopyAttrib
        ? {}
        : ((node as unknown as ProseMirrorMappedElement).attrs ?? {});
      const nextAttrs = { ...prevAttrs, ...attributes };
      Transforms.setNodes(
        editor,
        {
          type: typeName,
          attrs: Object.keys(nextAttrs).length > 0 ? nextAttrs : undefined,
        } as any,
        { at: path },
      );
    }
  });

  return true;
}

export function clearSlateNodes(editor: SlateEditor): boolean {
  if (!editor.selection) return false;

  SlateEditor.withoutNormalizing(editor, () => {
    // Unwrap list items & lists if inside any
    for (const itemType of Array.from(LIST_ITEM_TYPE_NAMES)) {
      liftSlateListItem(editor, itemType);
    }

    // Unwrap blockquotes containing selection
    Transforms.unwrapNodes(editor, {
      at: editor.selection!,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        (n as unknown as ProseMirrorMappedElement).type === "blockquote",
      split: true,
    });

    // Convert remaining non-paragraph blocks back to paragraph
    setSlateNodeType(editor, "paragraph", {}, true);
  });

  return true;
}

export function wrapSlateInBlock(
  editor: SlateEditor,
  wrapperType: string,
  attrs?: Record<string, any>,
): boolean {
  if (!editor.selection) return false;

  Transforms.wrapNodes(
    editor,
    {
      type: wrapperType,
      ...(attrs && Object.keys(attrs).length > 0 ? { attrs } : {}),
      children: [],
    } as any,
    {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SlateEditor.isBlock(editor, n) &&
        (n as unknown as ProseMirrorMappedElement).type !== wrapperType,
      mode: "highest",
    },
  );
  return true;
}

export function liftSlateBlock(editor: SlateEditor, wrapperType: string): boolean {
  if (!editor.selection) return false;
  Transforms.unwrapNodes(editor, {
    at: editor.selection,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      (n as unknown as ProseMirrorMappedElement).type === wrapperType,
    split: true,
  });
  return true;
}

export function liftSlateListItem(editor: SlateEditor, _itemType?: string): boolean {
  if (!editor.selection) return false;

  const itemEntries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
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
            LIST_ITEM_TYPE_NAMES.has((grandParent as unknown as ProseMirrorMappedElement).type)
          );
        })();

      // Lift item out of its immediate parent list
      Transforms.liftNodes(editor, { at: currentPath });

      // If it was at top-level list (now sitting directly under editor root), unwrap the item shell
      if (!isNestedInsideItem) {
        const liftedItemRefs = Array.from(
          SlateEditor.nodes(editor, {
            at: editor.selection ?? undefined,
            match: (n, p) =>
              p.length === 1 &&
              SlateElement.isElement(n) &&
              LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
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

export function sinkSlateListItem(editor: SlateEditor): boolean {
  if (!editor.selection) return false;
  const itemEntry = SlateEditor.above(editor, {
    at: editor.selection,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
  });
  if (!itemEntry) return false;

  const [itemNode, itemPath] = itemEntry;
  const itemIndex = itemPath[itemPath.length - 1];
  if (itemIndex === 0) return false; // Cannot sink first item

  const prevSiblingPath = Path.previous(itemPath);
  const [parentList] = SlateEditor.parent(editor, itemPath);
  const listEl = parentList as unknown as ProseMirrorMappedElement;
  const prevSibling = SlateEditor.node(editor, prevSiblingPath)[0] as unknown as ProseMirrorMappedElement;

  const existingNestedListIdx = prevSibling.children.findIndex(
    (child) => SlateElement.isElement(child) && (child as unknown as ProseMirrorMappedElement).type === listEl.type,
  );

  SlateEditor.withoutNormalizing(editor, () => {
    if (existingNestedListIdx !== -1) {
      const targetList = prevSibling.children[existingNestedListIdx] as unknown as ProseMirrorMappedElement;
      const targetPath = [...prevSiblingPath, existingNestedListIdx, targetList.children.length];
      Transforms.moveNodes(editor, { at: itemPath, to: targetPath });
    } else {
      const insertAt = [...prevSiblingPath, prevSibling.children.length];
      Transforms.insertNodes(
        editor,
        {
          type: listEl.type,
          ...(listEl.attrs ? { attrs: { ...listEl.attrs } } : {}),
          children: [itemNode],
        } as any,
        { at: insertAt },
      );
      Transforms.removeNodes(editor, { at: Path.next(prevSiblingPath) });
    }
  });

  return true;
}

export function toggleSlateList(
  editor: SlateEditor,
  listType: string,
  itemType: string,
  listAttrs?: Record<string, any>,
  itemAttrs?: Record<string, any>,
): boolean {
  if (!editor.selection) return false;

  const parentListEntry = SlateEditor.above(editor, {
    at: editor.selection,
    match: (n) =>
      !SlateEditor.isEditor(n) &&
      SlateElement.isElement(n) &&
      LIST_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
  });

  if (parentListEntry) {
    const [listNode, listPath] = parentListEntry;
    const currentListType = (listNode as unknown as ProseMirrorMappedElement).type;

    // Toggle off if already in the target list type
    if (currentListType === listType) {
      return liftSlateListItem(editor, itemType);
    }

    // Convert list type (e.g. bulletList <-> orderedList <-> taskList)
    SlateEditor.withoutNormalizing(editor, () => {
      Transforms.setNodes(
        editor,
        {
          type: listType,
          ...(listAttrs ? { attrs: listAttrs } : { attrs: undefined }),
        } as any,
        { at: listPath },
      );

      const childItems = (listNode as unknown as ProseMirrorMappedElement).children;
      for (let i = 0; i < childItems.length; i++) {
        const childPath = [...listPath, i];
        const child = childItems[i];
        if (SlateElement.isElement(child)) {
          const nextItemAttrs =
            itemType === "taskItem"
              ? { checked: false, ...(itemAttrs ?? {}) }
              : undefined;
          Transforms.setNodes(
            editor,
            {
              type: itemType,
              attrs: nextItemAttrs,
            } as any,
            { at: childPath },
          );
        }
      }
    });
    return true;
  }

  // Wrap selected top-level / lowest textblocks into list items inside a list
  const blockEntries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SlateEditor.isBlock(editor, n) &&
        !LIST_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type) &&
        !LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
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
      const el = node as unknown as ProseMirrorMappedElement;

      if (el.type !== "paragraph") {
        Transforms.setNodes(editor, { type: "paragraph" } as any, { at: path });
      }

      const resolvedItemAttrs =
        itemType === "taskItem" ? { checked: false, ...(itemAttrs ?? {}) } : itemAttrs;

      Transforms.wrapNodes(
        editor,
        {
          type: itemType,
          ...(resolvedItemAttrs ? { attrs: resolvedItemAttrs } : {}),
          children: [],
        } as any,
        { at: path },
      );
      itemPaths.push(path);
    }

    if (itemPaths.length > 0) {
      const firstPath = itemPaths[0];
      const lastPath = itemPaths[itemPaths.length - 1];
      const wrapRange = {
        anchor: SlateEditor.start(editor, firstPath),
        focus: SlateEditor.end(editor, lastPath),
      };

      Transforms.wrapNodes(
        editor,
        {
          type: listType,
          ...(listAttrs && Object.keys(listAttrs).length > 0 ? { attrs: listAttrs } : {}),
          children: [],
        } as any,
        {
          at: wrapRange,
          match: (n) =>
            !SlateEditor.isEditor(n) &&
            SlateElement.isElement(n) &&
            (n as unknown as ProseMirrorMappedElement).type === itemType,
          mode: "highest",
        },
      );
    }
  });

  return true;
}

export function setSlateTextAlign(
  editor: SlateEditor,
  align: TextAlign,
  allowedTypes: string[],
): boolean {
  if (!editor.selection) return false;
  const entries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        allowedTypes.includes((n as unknown as ProseMirrorMappedElement).type),
    }),
  );

  if (entries.length === 0) return false;

  SlateEditor.withoutNormalizing(editor, () => {
    for (const [node, path] of entries) {
      const el = node as unknown as ProseMirrorMappedElement;
      const nextAttrs = { ...(el.attrs ?? {}), textAlign: align };
      Transforms.setNodes(editor, { attrs: nextAttrs } as any, { at: path });
    }
  });

  return true;
}

export function canSetSlateTextAlign(
  editor: SlateEditor,
  align: TextAlign,
  allowedTypes: string[],
): boolean {
  const validAlignments: TextAlign[] = ["left", "center", "right", "justify"];
  if (!validAlignments.includes(align) || !editor.selection) return false;

  const entries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        allowedTypes.includes((n as unknown as ProseMirrorMappedElement).type),
    }),
  );
  return entries.length > 0;
}

// ---------------------------------------------------------------------------
// Main Tiptap-to-Slate Behavioral Plugin
// ---------------------------------------------------------------------------

/**
 * Enhances a Slate editor with the behaviors from `app/adapters/_tiptaps.ts`:
 * - ProseMirror schema `isInline`/`isVoid`
 * - History (`undo`/`redo`)
 * - Markdown block input rules + Typography replacements
 * - `keepOnSplit` mark preservation on Enter
 * - List/Heading/CodeBlock/Blockquote Enter & Backspace semantics
 * - HTML paste parsing via ProseMirror `DOMParser`
 * - Structural normalization
 */
export function withTiptapExtensions<T extends SlateEditor>(
  editor: T,
  config: SlateTiptapBridgeConfig = resolveSlateTiptapConfig(),
): T & SlateTiptapEditor {
  const withSchema = withProseMirrorSchema(editor, config.schema);
  const enhanced = withSlateHistory(withSchema) as T & SlateTiptapEditor;

  enhanced.schema = config.schema;
  enhanced.tiptapConfig = config;

  const { insertBreak, deleteBackward, insertText, insertData, normalizeNode } = enhanced;

  enhanced.insertBreak = () => {
    if (!enhanced.selection) {
      insertBreak();
      return;
    }

    const activeMarks = (SlateEditor.marks(enhanced) ?? {}) as Record<string, any>;

    // 1. Inside codeBlock: insert newline character instead of splitting the block
    const codeBlockEntry = SlateEditor.above(enhanced, {
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        (n as unknown as ProseMirrorMappedElement).type === "codeBlock",
    });
    if (codeBlockEntry) {
      enhanced.insertText("\n");
      return;
    }

    // 2. Inside listItem or taskItem: exit list if empty, otherwise split item (resetting checked=false)
    const listItemEntry = SlateEditor.above(enhanced, {
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
    });
    if (listItemEntry) {
      const [itemNode, itemPath] = listItemEntry;
      const itemEl = itemNode as unknown as ProseMirrorMappedElement;
      const isItemEmpty = SlateEditor.string(enhanced, itemPath).length === 0;

      if (isItemEmpty) {
        liftSlateListItem(enhanced, itemEl.type);
        return;
      }

      SlateEditor.withoutNormalizing(enhanced, () => {
        Transforms.splitNodes(enhanced, {
          match: (n) =>
            !SlateEditor.isEditor(n) &&
            SlateElement.isElement(n) &&
            (n as unknown as ProseMirrorMappedElement).type === itemEl.type,
          always: true,
        });

        // Reset taskItem checked state on newly created item
        if (itemEl.type === "taskItem") {
          const nextItemEntry = SlateEditor.above(enhanced, {
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              (n as unknown as ProseMirrorMappedElement).type === "taskItem",
          });
          if (nextItemEntry) {
            Transforms.setNodes(
              enhanced,
              { attrs: { ...(itemEl.attrs ?? {}), checked: false } } as any,
              { at: nextItemEntry[1] },
            );
          }
        }
      });
      restoreSplittableMarks(enhanced, activeMarks, config.splittableMarks);
      return;
    }

    // 3. Heading at end of block splits into a new paragraph
    const headingEntry = SlateEditor.above(enhanced, {
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        (n as unknown as ProseMirrorMappedElement).type === "heading",
    });
    if (
      headingEntry &&
      SlateRange.isCollapsed(enhanced.selection) &&
      SlateEditor.isEnd(enhanced, enhanced.selection.anchor, headingEntry[1])
    ) {
      SlateEditor.withoutNormalizing(enhanced, () => {
        Transforms.insertNodes(enhanced, {
          type: "paragraph",
          children: [{ text: "" }],
        } as any);
      });
      restoreSplittableMarks(enhanced, activeMarks, config.splittableMarks);
      return;
    }

    insertBreak();
    restoreSplittableMarks(enhanced, activeMarks, config.splittableMarks);
  };

  enhanced.deleteBackward = (unit) => {
    if (enhanced.selection && SlateRange.isCollapsed(enhanced.selection)) {
      const blockEntry = SlateEditor.above(enhanced, {
        match: (n) =>
          !SlateEditor.isEditor(n) && SlateElement.isElement(n) && SlateEditor.isBlock(enhanced, n),
      });

      if (blockEntry) {
        const [blockNode, blockPath] = blockEntry;
        const blockEl = blockNode as unknown as ProseMirrorMappedElement;
        const atStart = SlateEditor.isStart(enhanced, enhanced.selection.anchor, blockPath);

        if (atStart) {
          // Lift listItem / taskItem when pressing Backspace at start
          const parentListItem = SlateEditor.above(enhanced, {
            at: blockPath,
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
          });
          if (parentListItem && blockPath[blockPath.length - 1] === 0) {
            liftSlateListItem(enhanced);
            return;
          }

          // Unwrap blockquote at start
          const parentQuote = SlateEditor.above(enhanced, {
            at: blockPath,
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              (n as unknown as ProseMirrorMappedElement).type === "blockquote",
          });
          if (parentQuote && blockPath[blockPath.length - 1] === 0) {
            liftSlateBlock(enhanced, "blockquote");
            return;
          }

          // Convert heading or codeBlock at start into paragraph
          if (blockEl.type === "heading" || blockEl.type === "codeBlock") {
            Transforms.setNodes(enhanced, { type: "paragraph", attrs: undefined } as any, {
              at: blockPath,
            });
            return;
          }
        }
      }
    }

    deleteBackward(unit);
  };

  enhanced.insertText = (text) => {
    insertText(text);

    if (!enhanced.selection || !SlateRange.isCollapsed(enhanced.selection)) return;

    const blockEntry = SlateEditor.above(enhanced, {
      match: (n) =>
        !SlateEditor.isEditor(n) && SlateElement.isElement(n) && SlateEditor.isBlock(enhanced, n),
    });

    if (blockEntry) {
      const [blockNode, blockPath] = blockEntry;
      const blockEl = blockNode as unknown as ProseMirrorMappedElement;

      // Markdown block input rules inside empty-prefix paragraphs
      if (blockEl.type === "paragraph" && (text === " " || text === "`")) {
        const start = SlateEditor.start(enhanced, blockPath);
        const beforeText = SlateEditor.string(enhanced, {
          anchor: start,
          focus: enhanced.selection.anchor,
        });
        if (tryApplyBlockInputRule(enhanced, beforeText, blockPath)) {
          return;
        }
      }

      // Typography replacements (outside codeBlock / inline code)
      if (config.hasTypography && blockEl.type !== "codeBlock") {
        const activeMarks = (SlateEditor.marks(enhanced) ?? {}) as Record<string, any>;
        if (!activeMarks.code) {
          const lineStart = SlateEditor.start(enhanced, blockPath);
          const textBeforeCursor = SlateEditor.string(enhanced, {
            anchor: lineStart,
            focus: enhanced.selection.anchor,
          });

          for (const [pattern, replacement] of TYPOGRAPHY_REPLACEMENTS) {
            const match = pattern.exec(textBeforeCursor);
            if (match) {
              const matchLength = match[0].length;
              const focus = enhanced.selection.anchor;
              const anchor = SlateEditor.before(enhanced, focus, {
                distance: matchLength,
                unit: "character",
              });
              if (anchor) {
                SlateEditor.withoutNormalizing(enhanced, () => {
                  Transforms.select(enhanced, { anchor, focus });
                  enhanced.insertText(replacement);
                });
                break;
              }
            }
          }
        }
      }
    }
  };

  enhanced.insertData = (data: DataTransfer) => {
    const html = data.getData("text/html");
    if (html) {
      try {
        const nodes = htmlToSlateNodes(html, config.schema);
        if (nodes.length > 0) {
          Transforms.insertFragment(enhanced, nodes);
          return;
        }
      } catch {
        // Fallback to default Slate plain-text paste
      }
    }
    insertData(data);
  };

  enhanced.normalizeNode = ([node, path]) => {
    if (SlateEditor.isEditor(node)) {
      if (node.children.length === 0) {
        Transforms.insertNodes(
          enhanced,
          { type: "paragraph", children: [{ text: "" }] } as any,
          { at: [0] },
        );
        return;
      }
    }

    if (SlateElement.isElement(node)) {
      const el = node as unknown as ProseMirrorMappedElement;

      // Ensure listItem / taskItem & blockquote always contain block children, not bare Text nodes
      if (LIST_ITEM_TYPE_NAMES.has(el.type) || el.type === "blockquote") {
        for (let i = 0; i < el.children.length; i++) {
          const child = el.children[i];
          if (SlateText.isText(child)) {
            Transforms.wrapNodes(
              enhanced,
              { type: "paragraph", children: [] } as any,
              { at: [...path, i] },
            );
            return;
          }
        }
      }
    }

    normalizeNode([node, path]);
  };

  return enhanced;
}

function restoreSplittableMarks(
  editor: SlateEditor,
  previousMarks: Record<string, any>,
  splittableMarks: string[],
) {
  for (const [markName, value] of Object.entries(previousMarks)) {
    if (markName === "text" || !value) continue;
    if (splittableMarks.includes(markName)) {
      SlateEditor.addMark(editor, markName, value);
    } else {
      SlateEditor.removeMark(editor, markName);
    }
  }
}

/**
 * Creates a keyboard shortcut handler (`onKeyDown` for Slate `<Editable>`)
 * matching Tiptap's StarterKit + extension keymaps.
 */
export function createTiptapKeyDownHandler(
  editor: SlateTiptapEditor,
  onAfterCommand?: () => void,
) {
  return (event: React.KeyboardEvent<HTMLElement>) => {
    const isMod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();

    const toggleSimpleMark = (markName: string) => {
      event.preventDefault();
      const marks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
      if (marks[markName]) {
        SlateEditor.removeMark(editor, markName);
      } else {
        SlateEditor.addMark(editor, markName, true);
      }
      onAfterCommand?.();
    };

    if (isMod && !event.altKey) {
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        editor.undo();
        onAfterCommand?.();
        return;
      }
      if ((key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey)) {
        event.preventDefault();
        editor.redo();
        onAfterCommand?.();
        return;
      }
      if (key === "b" && !event.shiftKey) return toggleSimpleMark("bold");
      if (key === "i" && !event.shiftKey) return toggleSimpleMark("italic");
      if (key === "u" && !event.shiftKey) return toggleSimpleMark("underline");
      if (key === "e" && !event.shiftKey) return toggleSimpleMark("code");
      if (key === "s" && event.shiftKey) return toggleSimpleMark("strike");
      if (key === "." && !event.shiftKey) return toggleSimpleMark("superscript");
      if (key === "," && !event.shiftKey) return toggleSimpleMark("subscript");
      if (key === "h" && event.shiftKey) {
        event.preventDefault();
        const marks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
        if (marks.highlight) SlateEditor.removeMark(editor, "highlight");
        else SlateEditor.addMark(editor, "highlight", { color: "var(--tt-color-highlight-yellow)" });
        onAfterCommand?.();
        return;
      }
      if (key === "b" && event.shiftKey) {
        event.preventDefault();
        const inQuote = Boolean(
          SlateEditor.above(editor, {
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              (n as unknown as ProseMirrorMappedElement).type === "blockquote",
          }),
        );
        if (inQuote) liftSlateBlock(editor, "blockquote");
        else wrapSlateInBlock(editor, "blockquote");
        onAfterCommand?.();
        return;
      }
      if (key === "7" && event.shiftKey) {
        event.preventDefault();
        toggleSlateList(editor, "orderedList", "listItem");
        onAfterCommand?.();
        return;
      }
      if (key === "8" && event.shiftKey) {
        event.preventDefault();
        toggleSlateList(editor, "bulletList", "listItem");
        onAfterCommand?.();
        return;
      }
      if (key === "9" && event.shiftKey) {
        event.preventDefault();
        toggleSlateList(editor, "taskList", "taskItem");
        onAfterCommand?.();
        return;
      }
      if (event.shiftKey && ["l", "e", "r", "j"].includes(key)) {
        event.preventDefault();
        const alignMap: Record<string, TextAlign> = {
          l: "left",
          e: "center",
          r: "right",
          j: "justify",
        };
        setSlateTextAlign(editor, alignMap[key], editor.tiptapConfig.textAlignTypes);
        onAfterCommand?.();
        return;
      }
    }

    if (isMod && event.altKey) {
      if (["1", "2", "3", "4", "5", "6"].includes(key)) {
        event.preventDefault();
        const level = Number(key);
        const currentHeading = SlateEditor.above(editor, {
          match: (n) =>
            !SlateEditor.isEditor(n) &&
            SlateElement.isElement(n) &&
            (n as unknown as ProseMirrorMappedElement).type === "heading" &&
            (n as unknown as ProseMirrorMappedElement).attrs?.level === level,
        });
        if (currentHeading) setSlateNodeType(editor, "paragraph", {}, true);
        else setSlateNodeType(editor, "heading", { level });
        onAfterCommand?.();
        return;
      }
      if (key === "c") {
        event.preventDefault();
        const inCode = Boolean(
          SlateEditor.above(editor, {
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              (n as unknown as ProseMirrorMappedElement).type === "codeBlock",
          }),
        );
        setSlateNodeType(editor, inCode ? "paragraph" : "codeBlock");
        onAfterCommand?.();
        return;
      }
    }

    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      Transforms.insertNodes(editor, { type: "hardBreak", children: [{ text: "" }] } as any);
      Transforms.move(editor);
      onAfterCommand?.();
      return;
    }

    if (event.key === "Tab") {
      const inList = Boolean(
        SlateEditor.above(editor, {
          match: (n) =>
            !SlateEditor.isEditor(n) &&
            SlateElement.isElement(n) &&
            LIST_ITEM_TYPE_NAMES.has((n as unknown as ProseMirrorMappedElement).type),
        }),
      );
      if (inList) {
        event.preventDefault();
        if (event.shiftKey) liftSlateListItem(editor);
        else sinkSlateListItem(editor);
        onAfterCommand?.();
      }
    }
  };
}
