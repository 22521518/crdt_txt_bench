import {
  Editor as SlateEditor,
  Element as SlateElement,
  Path,
  Range as SlateRange,
  Text as SlateText,
  Transforms,
  type Descendant,
  type Point,
} from "slate";
import { ReactEditor } from "slate-react";
import { isAllowedUri } from "@/libs/components.utils";
import type { Content, LinkMarkAttributes, RichTextTransaction, TextAlign } from "../richtext-transaction";
import { canSlateSetMark, findSlateNodeAtPos, htmlToSlateNodes, isSlateActive, isSlateMarkActive, isSlateNodeActive, posToSlatePoint, prosemirrorJSONToSlate, type ProseMirrorMappedElement, type ProseMirrorMappedText } from "./_prosemirror";
import { canSetSlateTextAlign, clearSlateNodes, liftSlateBlock, liftSlateListItem, LIST_TYPE_NAMES, setSlateNodeType, setSlateTextAlign, toggleSlateList, wrapSlateInBlock, type SlateTiptapEditor } from "./_tiptaps";

type QueuedSlateStep = (editor: SlateTiptapEditor) => void;

export class SlateTransaction implements RichTextTransaction {
  private readonly steps: QueuedSlateStep[] = [];
  private readonly meta = new Map<string, any>();

  constructor(
    private readonly slateEditor: SlateTiptapEditor,
    private readonly onCommitted?: (meta: ReadonlyMap<string, any>) => void,
  ) { }

  get currentTransaction() {
    return {
      steps: this.steps,
      meta: this.meta,
    };
  }

  focus() {
    this.steps.push((editor) => {
      try {
        if (!ReactEditor.isFocused(editor as unknown as ReactEditor)) {
          ReactEditor.focus(editor as unknown as ReactEditor);
        }
      } catch {
        // Editor may not be mounted in DOM yet (headless/SSR)
      }
      if (!editor.selection && editor.children.length > 0) {
        Transforms.select(editor, SlateEditor.start(editor, []));
      }
    });
    return this;
  }

  insertContent(content: Content, position?: number | { from: number; to: number }) {
    this.steps.push((editor) => {
      if (position !== undefined) {
        const range = typeof position === "number"
          ? posToSlatePoint(editor, position)
          : {
            anchor: posToSlatePoint(editor, position.from),
            focus: posToSlatePoint(editor, position.to),
          };
        Transforms.select(editor, range);
      }

      if (content === null || content === undefined) return;

      if (typeof content === "string") {
        const trimmed = content.trim();
        const looksLikeHtml = /^<[a-zA-Z][\s\S]*>$/.test(trimmed);
        if (looksLikeHtml) {
          const nodes = htmlToSlateNodes(content, editor.schema);
          if (nodes.length > 0) Transforms.insertFragment(editor, nodes);
        } else {
          editor.insertText(content);
        }
        return;
      }

      if (typeof content === "object") {
        if (!Array.isArray(content) && content.type === "text") {
          const text = content.text ?? "";
          if (Array.isArray(content.marks) && content.marks.length > 0) {
            const leaf: ProseMirrorMappedText = { text };
            for (const m of content.marks) {
              if (m?.type) leaf[m.type] = m.attrs && Object.keys(m.attrs).length > 0 ? { ...m.attrs } : true;
            }
            Transforms.insertNodes(editor, leaf as unknown as Descendant);
          } else {
            editor.insertText(text);
          }
          return;
        }

        const nodes = prosemirrorJSONToSlate(content);
        if (nodes.length > 0) Transforms.insertFragment(editor, nodes);
      }
    });
    return this;
  }

  setMark(name: string, attributes?: Record<string, any>) {
    this.steps.push((editor) => {
      const targetMark = editor.schema.marks[name];
      if (!targetMark || !editor.selection) return;

      // Enforce ProseMirror mark exclusion rules (e.g. `code` excludes other marks)
      const currentMarks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
      for (const existingName of Object.keys(currentMarks)) {
        if (existingName === "text" || existingName === name || !currentMarks[existingName]) continue;
        const existingMark = editor.schema.marks[existingName];
        if (
          existingMark &&
          (existingMark.excludes(targetMark) || targetMark.excludes(existingMark))
        ) {
          SlateEditor.removeMark(editor, existingName);
        }
      }

      const existingVal = currentMarks[name];
      const existingAttrs =
        typeof existingVal === "object" && existingVal !== null ? existingVal : {};
      const mergedAttrs = attributes ? { ...existingAttrs, ...attributes } : existingAttrs;
      const markValue = Object.keys(mergedAttrs).length > 0 ? mergedAttrs : true;

      SlateEditor.addMark(editor, name, markValue);
    });
    return this;
  }

  unsetMark(name: string, options?: { extendEmptyMarkRange?: boolean }) {
    this.steps.push((editor) => {
      if (!editor.selection) return;
      if (options?.extendEmptyMarkRange && SlateRange.isCollapsed(editor.selection)) {
        extendSelectionToMarkRange(editor, name);
      }
      SlateEditor.removeMark(editor, name);
    });
    return this;
  }

  isMarkTogglable(
    name: string,
    attributes?: Record<string, any>,
    _options?: { extendEmptyMarkRange?: boolean },
  ): boolean {
    if (!this.slateEditor.schema.marks[name]) return false;
    if (isSlateMarkActive(this.slateEditor, name, attributes)) return true;
    return canSlateSetMark(this.slateEditor, this.slateEditor.schema, name);
  }

  toggleMark(
    name: string,
    attributes?: Record<string, any>,
    options?: { extendEmptyMarkRange?: boolean },
  ) {
    this.steps.push((editor) => {
      if (!editor.selection || !editor.schema.marks[name]) return;
      const active = isSlateMarkActive(editor, name, attributes);
      if (active) {
        if (options?.extendEmptyMarkRange && SlateRange.isCollapsed(editor.selection)) {
          extendSelectionToMarkRange(editor, name);
        }
        SlateEditor.removeMark(editor, name);
      } else {
        const currentMarks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
        const existingVal = currentMarks[name];
        const existingAttrs =
          typeof existingVal === "object" && existingVal !== null ? existingVal : {};
        const mergedAttrs = attributes ? { ...existingAttrs, ...attributes } : existingAttrs;
        SlateEditor.addMark(
          editor,
          name,
          Object.keys(mergedAttrs).length > 0 ? mergedAttrs : true,
        );
      }
    });
    return this;
  }

  updateAttribute(typeOrName: string | any, attributes: Record<string, any>) {
    const targetName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((editor) => {
      if (!targetName || !editor.selection) return;
      if (editor.schema.nodes[targetName]) {
        const entries = Array.from(
          SlateEditor.nodes(editor, {
            at: editor.selection,
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              (n as unknown as ProseMirrorMappedElement).type === targetName,
          }),
        );
        for (const [node, path] of entries) {
          const prevAttrs = (node as unknown as ProseMirrorMappedElement).attrs ?? {};
          Transforms.setNodes(editor, { attrs: { ...prevAttrs, ...attributes } } as any, {
            at: path,
          });
        }
      } else if (editor.schema.marks[targetName]) {
        const currentMarks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
        const existing = currentMarks[targetName];
        const prevAttrs = typeof existing === "object" && existing !== null ? existing : {};
        SlateEditor.addMark(editor, targetName, { ...prevAttrs, ...attributes });
      }
    });
    return this;
  }

  setLink(attributes: LinkMarkAttributes) {
    if (isAllowedUri(attributes.href)) {
      this.setMark("link", attributes).setMeta("preventAutolink", true);
    }
    return this;
  }

  toggleLink(attributes?: LinkMarkAttributes) {
    const href = attributes?.href;
    if (href && isAllowedUri(href)) {
      this.toggleMark("link", attributes, { extendEmptyMarkRange: true }).setMeta(
        "preventAutolink",
        true,
      );
    }
    return this;
  }

  unsetLink() {
    this.unsetMark("link", { extendEmptyMarkRange: true }).setMeta("preventAutolink", true);
    return this;
  }

  extendMarkRange(name: string) {
    this.steps.push((editor) => {
      extendSelectionToMarkRange(editor, name);
    });
    return this;
  }

  setNode(name: string | any, attributes?: Record<string, any>, disableCopyAttrib?: boolean) {
    this.steps.push((editor) => {
      // Handle NodeSelection-like object returned by `adapter.createNode(pos)` in toolbar hooks
      if (typeof name === "object" && name !== null && !("spec" in name)) {
        if ("path" in name && Array.isArray(name.path) && SlateEditor.hasPath(editor, name.path)) {
          Transforms.select(editor, name.path);
        }
        return;
      }

      const typeName = typeof name === "string" ? name : name?.name;
      if (!typeName) return;
      const nodeType = editor.schema.nodes[typeName];
      if (!nodeType || !nodeType.isTextblock) return;

      setSlateNodeType(editor, typeName, attributes ?? {}, Boolean(disableCopyAttrib));
    });
    return this;
  }

  setMeta(key: string, value: any) {
    this.meta.set(key, value);
    return this;
  }

  clearNodes() {
    this.steps.push((editor) => {
      clearSlateNodes(editor);
    });
    return this;
  }

  isNodeTogglable(
    typeOrName: string | any,
    toggleTypeOrName: string | any,
    _attributes?: Record<string, any>,
  ): boolean {
    const name = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    const toggleName =
      typeof toggleTypeOrName === "string" ? toggleTypeOrName : toggleTypeOrName?.name;
    const nodeType = name ? this.slateEditor.schema.nodes[name] : undefined;
    const toggleType = toggleName ? this.slateEditor.schema.nodes[toggleName] : undefined;
    return Boolean(nodeType?.isTextblock && toggleType?.isTextblock && this.slateEditor.selection);
  }

  toggleNode(
    typeOrName: string | any,
    toggleTypeOrName: string | any,
    attributes?: Record<string, any>,
  ) {
    const name = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    const toggleName =
      typeof toggleTypeOrName === "string" ? toggleTypeOrName : toggleTypeOrName?.name;

    this.steps.push((editor) => {
      if (!name || !toggleName) return;
      const active = isSlateNodeActive(editor, name, attributes);
      if (active) {
        setSlateNodeType(editor, toggleName, attributes ?? {}, true);
      } else {
        setSlateNodeType(editor, name, attributes ?? {}, false);
      }
    });
    return this;
  }

  selectTextblockEnd() {
    this.steps.push((editor) => {
      if (!editor.selection) return;
      const blockEntry = SlateEditor.above(editor, {
        at: editor.selection.focus,
        match: (n) =>
          !SlateEditor.isEditor(n) && SlateElement.isElement(n) && SlateEditor.isBlock(editor, n),
      });
      if (blockEntry) {
        Transforms.select(editor, SlateEditor.end(editor, blockEntry[1]));
      }
    });
    return this;
  }

  setTextSelection(from: number, to: number) {
    this.steps.push((editor) => {
      const anchor = posToSlatePoint(editor, from);
      const focus = posToSlatePoint(editor, to);
      Transforms.select(editor, { anchor, focus });
    });
    return this;
  }

  setNodeSelection(position: number) {
    this.steps.push((editor) => {
      const found = findSlateNodeAtPos(editor, position);
      if (found) {
        Transforms.select(editor, found.path);
      }
    });
    return this;
  }

  liftListItem(typeOrName: string | any) {
    const itemType = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((editor) => {
      liftSlateListItem(editor, itemType);
    });
    return this;
  }

  lift(typeOrName: string | any) {
    const typeName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((editor) => {
      if (!typeName) return;
      if (LIST_TYPE_NAMES.has(typeName)) {
        if (isSlateActive(editor, editor.schema, typeName)) {
          liftSlateListItem(editor);
        }
        return;
      }
      liftSlateBlock(editor, typeName);
    });
    return this;
  }

  isWrapTogglable(typeOrName: string | any, _attributes?: Record<string, any>): boolean {
    const typeName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    return Boolean(typeName && this.slateEditor.schema.nodes[typeName] && this.slateEditor.selection);
  }

  isListTogglable(
    listTypeOrName: string | any,
    itemTypeOrName: string | any,
    _keepMarks?: boolean,
    _attributes?: Record<string, any>,
  ): boolean {
    const listName = typeof listTypeOrName === "string" ? listTypeOrName : listTypeOrName?.name;
    const itemName = typeof itemTypeOrName === "string" ? itemTypeOrName : itemTypeOrName?.name;
    return Boolean(
      listName &&
      itemName &&
      this.slateEditor.schema.nodes[listName] &&
      this.slateEditor.schema.nodes[itemName] &&
      this.slateEditor.selection,
    );
  }

  isTaskListTogglable(): boolean {
    return this.isListTogglable("taskList", "taskItem");
  }

  isBulletListTogglable(): boolean {
    return this.isListTogglable("bulletList", "listItem");
  }

  isOrderedListTogglable(): boolean {
    return this.isListTogglable("orderedList", "listItem");
  }

  wrapIn(typeOrName: string | any, attributes?: Record<string, any>) {
    const typeName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((editor) => {
      if (!typeName) return;
      wrapSlateInBlock(editor, typeName, attributes);
    });
    return this;
  }

  toggleList(
    listTypeOrName: string | any,
    itemTypeOrName: string | any,
    _keepMarks?: boolean,
    attributes?: Record<string, any>,
  ) {
    const listName = typeof listTypeOrName === "string" ? listTypeOrName : listTypeOrName?.name;
    const itemName = typeof itemTypeOrName === "string" ? itemTypeOrName : itemTypeOrName?.name;
    this.steps.push((editor) => {
      if (!listName || !itemName) return;
      toggleSlateList(editor, listName, itemName, attributes);
    });
    return this;
  }

  toggleTaskList() {
    return this.toggleList("taskList", "taskItem");
  }

  toggleBulletList() {
    return this.toggleList("bulletList", "listItem");
  }

  toggleOrderedList() {
    return this.toggleList("orderedList", "listItem");
  }

  isTextAlignUsable(align: TextAlign): boolean {
    return canSetSlateTextAlign(
      this.slateEditor,
      align,
      this.slateEditor.tiptapConfig.textAlignTypes,
    );
  }

  setTextAlign(align: TextAlign) {
    this.steps.push((editor) => {
      setSlateTextAlign(editor, align, editor.tiptapConfig.textAlignTypes);
    });
    return this;
  }

  commit(): boolean {
    try {
      SlateEditor.withoutNormalizing(this.slateEditor, () => {
        for (const step of this.steps) {
          step(this.slateEditor);
        }
      });
      this.onCommitted?.(this.meta);
      return true;
    } catch (error) {
      console.error("[slate-transaction]:", error);
      return false;
    }
  }
}

function extendSelectionToMarkRange(editor: SlateEditor, markName: string): void {
  if (!editor.selection || !SlateRange.isCollapsed(editor.selection)) return;

  const anchor = editor.selection.anchor;
  const blockEntry = SlateEditor.above(editor, {
    at: anchor,
    match: (n) =>
      !SlateEditor.isEditor(n) && SlateElement.isElement(n) && SlateEditor.isBlock(editor, n),
  });
  if (!blockEntry) return;

  const [blockNode, blockPath] = blockEntry;
  const textLeaves = Array.from(
    SlateEditor.nodes(editor, { at: blockPath, match: (n) => SlateText.isText(n) }),
  );
  const currentIdx = textLeaves.findIndex(([, p]) => Path.equals(p, anchor.path));
  if (currentIdx === -1) return;

  const currentLeaf = textLeaves[currentIdx][0] as unknown as ProseMirrorMappedText;
  if (!currentLeaf[markName]) return;

  let startIdx = currentIdx;
  while (
    startIdx > 0 &&
    Boolean((textLeaves[startIdx - 1][0] as unknown as ProseMirrorMappedText)[markName])
  ) {
    startIdx--;
  }

  let endIdx = currentIdx;
  while (
    endIdx < textLeaves.length - 1 &&
    Boolean((textLeaves[endIdx + 1][0] as unknown as ProseMirrorMappedText)[markName])
  ) {
    endIdx++;
  }

  const startPoint: Point = { path: textLeaves[startIdx][1], offset: 0 };
  const endLeaf = textLeaves[endIdx][0] as SlateText;
  const endPoint: Point = { path: textLeaves[endIdx][1], offset: endLeaf.text.length };

  // Avoid unused variable warning on blockNode while keeping clarity
  void blockNode;
  Transforms.select(editor, { anchor: startPoint, focus: endPoint });
}
