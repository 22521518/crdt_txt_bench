import {
  Editor as SlateEditor,
  Element as SlateElement,
  Range as SlateRange,
  Transforms,
  type Descendant,
} from "slate";
import { ReactEditor } from "slate-react";
import { isAllowedUri } from "@/libs/components.utils";
import type {
  Content,
  LinkMarkAttributes,
  RichTextTransaction,
  TextAlign,
} from "../richtext-transaction";
import {
  addSlateMark,
  canSetSlateMark,
  canSetSlateTextAlign,
  clearSlateBlocks,
  extendSlateSelectionToMarkRange,
  isSlateBlockActive,
  isSlateMarkActive,
  liftSlateListItem,
  setSlateTextAlign,
  setSlateTextBlockType,
  toggleSlateList,
  toggleSlateMark,
  unwrapSlateBlock,
  wrapSlateBlock,
} from "./slate-commands";
import { deserializeHTMLToSlate } from "./slate-html";
import {
  SLATE_LIST_TYPES,
  SLATE_SUPPORTED_MARKS,
  toSlateElementType,
  type SlateCustomEditor,
  type SlateCustomElement,
} from "./slate-types";

type QueuedSlateStep = (editor: SlateCustomEditor) => void;

export class SlateTransaction implements RichTextTransaction {
  private readonly steps: QueuedSlateStep[] = [];
  private readonly meta = new Map<string, any>();

  constructor(
    private readonly slateEditor: SlateCustomEditor,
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
        if (!ReactEditor.isFocused(editor)) {
          ReactEditor.focus(editor);
        }
      } catch {
        // Editor may not be mounted in DOM yet (SSR/headless)
      }
      if (!editor.selection && editor.children.length > 0) {
        Transforms.select(editor, SlateEditor.start(editor, [0]));
      }
    });
    return this;
  }

  insertContent(content: Content, _position?: number | { from: number; to: number }) {
    this.steps.push((editor) => {
      if (content === null || content === undefined) return;

      if (!editor.selection && editor.children.length > 0) {
        Transforms.select(editor, SlateEditor.end(editor, []));
      }

      if (typeof content === "string") {
        const trimmed = content.trim();
        const looksLikeHtml = /^<[a-zA-Z][\s\S]*>$/.test(trimmed);
        if (looksLikeHtml) {
          const nodes = deserializeHTMLToSlate(content);
          if (nodes.length > 0) {
            Transforms.insertFragment(editor, nodes);
          }
        } else {
          editor.insertText(content);
        }
        return;
      }

      // Handle `{ type: "text", text }` payload passed by link popover on collapsed selection
      if (typeof content === "object" && !Array.isArray(content) && content.type === "text") {
        const text = content.text ?? "";
        if (text.length > 0) {
          editor.insertText(text);
        }
        return;
      }

      // Native Slate `Descendant[]` fragment
      if (Array.isArray(content) && content.length > 0) {
        Transforms.insertFragment(editor, content as unknown as Descendant[]);
      }
    });
    return this;
  }

  setMark(name: string, attributes?: Record<string, any>) {
    this.steps.push((editor) => {
      if (!SLATE_SUPPORTED_MARKS.has(name) || !editor.selection) return;
      addSlateMark(editor, name, attributes);
    });
    return this;
  }

  unsetMark(name: string, options?: { extendEmptyMarkRange?: boolean }) {
    this.steps.push((editor) => {
      if (!editor.selection) return;
      if (options?.extendEmptyMarkRange && SlateRange.isCollapsed(editor.selection)) {
        extendSlateSelectionToMarkRange(editor, name);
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
    if (!SLATE_SUPPORTED_MARKS.has(name)) return false;
    if (isSlateMarkActive(this.slateEditor, name, attributes)) return true;
    return canSetSlateMark(this.slateEditor, name);
  }

  toggleMark(
    name: string,
    attributes?: Record<string, any>,
    options?: { extendEmptyMarkRange?: boolean },
  ) {
    this.steps.push((editor) => {
      if (!SLATE_SUPPORTED_MARKS.has(name) || !editor.selection) return;
      toggleSlateMark(editor, name, attributes, options);
    });
    return this;
  }

  updateAttribute(typeOrName: string | any, attributes: Record<string, any>) {
    const targetName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((editor) => {
      if (!targetName || !editor.selection) return;
      const slateType = toSlateElementType(targetName);
      if (slateType) {
        const entries = Array.from(
          SlateEditor.nodes(editor, {
            at: editor.selection,
            match: (n) =>
              !SlateEditor.isEditor(n) &&
              SlateElement.isElement(n) &&
              (n as SlateCustomElement).type === slateType,
          }),
        );
        for (const [, path] of entries) {
          const patch: Record<string, any> = {};
          if ("level" in attributes) patch.level = Number(attributes.level);
          if ("textAlign" in attributes) patch.align = attributes.textAlign ?? undefined;
          if ("checked" in attributes) patch.checked = Boolean(attributes.checked);
          if ("language" in attributes) patch.language = attributes.language;
          if (Object.keys(patch).length > 0) {
            Transforms.setNodes(editor, patch as Partial<SlateCustomElement>, { at: path });
          }
        }
      } else if (SLATE_SUPPORTED_MARKS.has(targetName)) {
        addSlateMark(editor, targetName, attributes);
      }
    });
    return this;
  }

  setLink(attributes: LinkMarkAttributes) {
    if (isAllowedUri(attributes.href))
      this.setMark("link", attributes).setMeta("preventAutolink", true);
    return this;
  }

  toggleLink(attributes?: LinkMarkAttributes) {
    const href = attributes?.href;
    if (href && isAllowedUri(href))
      this.toggleMark("link", attributes, { extendEmptyMarkRange: true }).setMeta("preventAutolink", true);
    return this;
  }

  unsetLink() {
    this.unsetMark("link", { extendEmptyMarkRange: true }).setMeta("preventAutolink", true);
    return this;
  }

  extendMarkRange(name: string) {
    this.steps.push((editor) => {
      extendSlateSelectionToMarkRange(editor, name);
    });
    return this;
  }

  setNode(name: string | any, attributes?: Record<string, any>, disableCopyAttrib?: boolean) {
    this.steps.push((editor) => {
      // Opaque block handle returned by `adapter.createNode(pos)` for UI toolbar pre-selection
      if (typeof name === "object" && name !== null && "__slateBlockIndex" in name) {
        const idx = Number(name.__slateBlockIndex);
        if (!editor.selection && Number.isInteger(idx) && SlateEditor.hasPath(editor, [idx])) {
          Transforms.select(editor, SlateEditor.end(editor, [idx]));
        }
        return;
      }

      const rawName = typeof name === "string" ? name : name?.name;
      if (!rawName) return;
      const slateType = toSlateElementType(rawName);
      if (slateType === "paragraph" || slateType === "heading" || slateType === "code-block") {
        setSlateTextBlockType(editor, slateType, attributes ?? {}, Boolean(disableCopyAttrib));
      }
    });
    return this;
  }

  setMeta(key: string, value: any) {
    this.meta.set(key, value);
    return this;
  }

  clearNodes() {
    this.steps.push((editor) => {
      clearSlateBlocks(editor);
    });
    return this;
  }

  isNodeTogglable(
    typeOrName: string | any,
    toggleTypeOrName: string | any,
    _attributes?: Record<string, any>,
  ): boolean {
    if (!this.slateEditor.selection) return false;
    const a = toSlateElementType(typeof typeOrName === "string" ? typeOrName : typeOrName?.name ?? "");
    const b = toSlateElementType(
      typeof toggleTypeOrName === "string" ? toggleTypeOrName : toggleTypeOrName?.name ?? "",
    );
    const textBlocks = new Set(["paragraph", "heading", "code-block"]);
    return Boolean(a && b && textBlocks.has(a) && textBlocks.has(b));
  }

  toggleNode(
    typeOrName: string | any,
    toggleTypeOrName: string | any,
    attributes?: Record<string, any>,
  ) {
    const rawName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    const rawToggle = typeof toggleTypeOrName === "string" ? toggleTypeOrName : toggleTypeOrName?.name;

    this.steps.push((editor) => {
      if (!rawName || !rawToggle) return;
      const slateType = toSlateElementType(rawName);
      const toggleType = toSlateElementType(rawToggle);
      if (
        (slateType !== "paragraph" && slateType !== "heading" && slateType !== "code-block") ||
        (toggleType !== "paragraph" && toggleType !== "heading" && toggleType !== "code-block")
      ) {
        return;
      }

      if (isSlateBlockActive(editor, slateType, attributes)) {
        setSlateTextBlockType(editor, toggleType, attributes ?? {}, true);
      } else {
        setSlateTextBlockType(editor, slateType, attributes ?? {}, false);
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
          !SlateEditor.isEditor(n) &&
          SlateElement.isElement(n) &&
          SlateEditor.isBlock(editor, n),
      });
      if (blockEntry) {
        Transforms.select(editor, SlateEditor.end(editor, blockEntry[1]));
      }
    });
    return this;
  }

  setTextSelection(_from: number, _to: number) {
    // Slate uses native Path/Offset points rather than ProseMirror linear offsets.
    // Preserving the current Slate selection avoids corrupting cursor paths.
    return this;
  }

  setNodeSelection(position: number) {
    this.steps.push((editor) => {
      if (SlateEditor.hasPath(editor, [position])) {
        Transforms.select(editor, [position]);
      }
    });
    return this;
  }

  liftListItem(_typeOrName: string | any) {
    this.steps.push((editor) => {
      liftSlateListItem(editor);
    });
    return this;
  }

  lift(typeOrName: string | any) {
    const rawName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((editor) => {
      if (!rawName) return;
      const slateType = toSlateElementType(rawName);
      if (!slateType) return;

      if (SLATE_LIST_TYPES.has(slateType)) {
        if (isSlateBlockActive(editor, slateType)) {
          liftSlateListItem(editor);
        }
        return;
      }
      unwrapSlateBlock(editor, slateType);
    });
    return this;
  }

  isWrapTogglable(typeOrName: string | any, _attributes?: Record<string, any>): boolean {
    if (!this.slateEditor.selection) return false;
    const rawName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    return toSlateElementType(rawName ?? "") === "blockquote";
  }

  isListTogglable(
    listTypeOrName: string | any,
    _itemTypeOrName: string | any,
    _keepMarks?: boolean,
    _attributes?: Record<string, any>,
  ): boolean {
    if (!this.slateEditor.selection) return false;
    const rawList = typeof listTypeOrName === "string" ? listTypeOrName : listTypeOrName?.name;
    const slateType = toSlateElementType(rawList ?? "");
    return Boolean(slateType && SLATE_LIST_TYPES.has(slateType));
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

  wrapIn(typeOrName: string | any, _attributes?: Record<string, any>) {
    const rawName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((editor) => {
      if (toSlateElementType(rawName ?? "") === "blockquote") {
        wrapSlateBlock(editor, "blockquote");
      }
    });
    return this;
  }

  toggleList(
    listTypeOrName: string | any,
    _itemTypeOrName: string | any,
    _keepMarks?: boolean,
    _attributes?: Record<string, any>,
  ) {
    const rawList = typeof listTypeOrName === "string" ? listTypeOrName : listTypeOrName?.name;
    this.steps.push((editor) => {
      const slateType = toSlateElementType(rawList ?? "");
      if (
        slateType === "bulleted-list" ||
        slateType === "numbered-list" ||
        slateType === "task-list"
      ) {
        toggleSlateList(editor, slateType);
      }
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
    return canSetSlateTextAlign(this.slateEditor, align);
  }

  setTextAlign(align: TextAlign) {
    this.steps.push((editor) => {
      setSlateTextAlign(editor, align);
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
