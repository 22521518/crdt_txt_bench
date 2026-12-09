import { isAllowedUri } from "@/libs/components.utils";
import type {
  Content,
  LinkMarkAttributes,
  RichTextTransaction,
  TextAlign,
} from "../richtext-transaction";
import {
  applyQuillMark,
  canSetQuillMark,
  canSetQuillTextAlign,
  clearQuillBlockFormats,
  extendQuillSelectionToMarkRange,
  getQuillEffectiveRange,
  isQuillFeatureActive,
  liftQuillListItem,
  QUILL_SUPPORTED_MARKS,
  setQuillBlockType,
  setQuillTextAlign,
  toggleQuillList,
  unsetQuillMark,
  type QuillInstanceLike,
  type QuillRangeLike,
} from "./quill-formats";

export interface QuillTransactionTarget {
  quill: QuillInstanceLike | null;
  lastSelection: QuillRangeLike | null;
}

type QueuedQuillStep = (quill: QuillInstanceLike, target: QuillTransactionTarget) => void;

export class QuillTransaction implements RichTextTransaction {
  private readonly steps: QueuedQuillStep[] = [];
  private readonly meta = new Map<string, any>();
  private pendingLinkHref: string | null = null;

  constructor(
    private readonly target: QuillTransactionTarget,
    private readonly onCommitted?: (meta: ReadonlyMap<string, any>) => void,
  ) {}

  get currentTransaction() {
    return {
      steps: this.steps,
      meta: this.meta,
    };
  }

  focus() {
    this.steps.push((quill, target) => {
      if (!quill.hasFocus()) {
        quill.focus();
      }
      if (!quill.getSelection()) {
        const range = getQuillEffectiveRange(quill, target.lastSelection);
        quill.setSelection(range.index, range.length, "silent");
      }
    });
    return this;
  }

  insertContent(content: Content, position?: number | { from: number; to: number }) {
    this.steps.push((quill, target) => {
      let range = getQuillEffectiveRange(quill, target.lastSelection);

      if (position !== undefined) {
        const maxLen = Math.max(0, quill.getLength() - 1);
        if (typeof position === "number") {
          const clamped = Math.max(0, Math.min(position, maxLen));
          range = { index: clamped, length: 0 };
        } else {
          const from = Math.max(0, Math.min(position.from, maxLen));
          const to = Math.max(from, Math.min(position.to, maxLen));
          range = { index: from, length: to - from };
        }
        quill.setSelection(range.index, range.length, "silent");
      }

      if (content === null || content === undefined) return;

      if (typeof content === "string") {
        const trimmed = content.trim();
        const looksLikeHtml = /^<[a-zA-Z][\s\S]*>$/.test(trimmed);
        if (looksLikeHtml) {
          if (range.length > 0) {
            quill.deleteText(range.index, range.length, "api");
          }
          quill.clipboard.dangerouslyPasteHTML(range.index, content, "api");
        } else {
          if (range.length > 0) {
            quill.deleteText(range.index, range.length, "api");
          }
          const inlineFormats = this.pendingLinkHref ? { link: this.pendingLinkHref } : undefined;
          if (inlineFormats) {
            quill.insertText(range.index, content, inlineFormats, "user");
          } else {
            quill.insertText(range.index, content, "user");
          }
          quill.setSelection(range.index + content.length, 0, "silent");
        }
        return;
      }

      // Handle `{ type: "text", text }` payload passed by link popover on collapsed selection
      if (typeof content === "object" && !Array.isArray(content) && content.type === "text") {
        const text = content.text ?? "";
        if (text.length === 0) return;
        if (range.length > 0) {
          quill.deleteText(range.index, range.length, "api");
        }
        const formats = this.pendingLinkHref ? { link: this.pendingLinkHref } : undefined;
        if (formats) {
          quill.insertText(range.index, text, formats, "user");
        } else {
          quill.insertText(range.index, text, "user");
        }
        quill.setSelection(range.index + text.length, 0, "silent");
        return;
      }

      // Native Quill Delta `{ ops: [...] }`
      if (typeof content === "object" && "ops" in content && Array.isArray((content as any).ops)) {
        const ops: any[] = [];
        if (range.index > 0) ops.push({ retain: range.index });
        if (range.length > 0) ops.push({ delete: range.length });
        ops.push(...(content as any).ops);
        quill.updateContents({ ops }, "api");
      }
    });
    return this;
  }

  setMark(name: string, attributes?: Record<string, any>) {
    this.steps.push((quill, target) => {
      if (!QUILL_SUPPORTED_MARKS.has(name)) return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      if (!quill.getSelection()) {
        quill.setSelection(range.index, range.length, "silent");
      }
      if (name === "link" && attributes?.href) {
        this.pendingLinkHref = attributes.href;
      }
      applyQuillMark(quill, name, attributes);
    });
    return this;
  }

  unsetMark(name: string, options?: { extendEmptyMarkRange?: boolean }) {
    this.steps.push((quill, target) => {
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      if (!quill.getSelection()) {
        quill.setSelection(range.index, range.length, "silent");
      }
      if (options?.extendEmptyMarkRange && range.length === 0) {
        extendQuillSelectionToMarkRange(quill, name, target.lastSelection);
      }
      unsetQuillMark(quill, name);
    });
    return this;
  }

  isMarkTogglable(
    name: string,
    attributes?: Record<string, any>,
    _options?: { extendEmptyMarkRange?: boolean },
  ): boolean {
    if (!this.target.quill || !QUILL_SUPPORTED_MARKS.has(name)) return false;
    const range = getQuillEffectiveRange(this.target.quill, this.target.lastSelection);
    if (isQuillFeatureActive(this.target.quill, range, name, attributes)) return true;
    return canSetQuillMark(this.target.quill, range, name);
  }

  toggleMark(
    name: string,
    attributes?: Record<string, any>,
    options?: { extendEmptyMarkRange?: boolean },
  ) {
    this.steps.push((quill, target) => {
      if (!QUILL_SUPPORTED_MARKS.has(name)) return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      if (!quill.getSelection()) {
        quill.setSelection(range.index, range.length, "silent");
      }

      if (isQuillFeatureActive(quill, range, name, attributes)) {
        if (options?.extendEmptyMarkRange && range.length === 0) {
          extendQuillSelectionToMarkRange(quill, name, target.lastSelection);
        }
        unsetQuillMark(quill, name);
      } else {
        applyQuillMark(quill, name, attributes);
      }
    });
    return this;
  }

  updateAttribute(typeOrName: string | any, attributes: Record<string, any>) {
    const targetName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((quill, target) => {
      if (!targetName) return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      if (!quill.getSelection()) {
        quill.setSelection(range.index, range.length, "silent");
      }

      if (targetName === "heading" && attributes.level !== undefined) {
        quill.formatLine(range.index, range.length, "header", Number(attributes.level), "user");
      } else if (targetName === "taskItem" && attributes.checked !== undefined) {
        quill.formatLine(
          range.index,
          range.length,
          "list",
          attributes.checked ? "checked" : "unchecked",
          "user",
        );
      } else if (attributes.textAlign !== undefined) {
        setQuillTextAlign(quill, range, attributes.textAlign);
      } else if (QUILL_SUPPORTED_MARKS.has(targetName)) {
        applyQuillMark(quill, targetName, attributes);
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
    this.steps.push((quill, target) => {
      const nextRange = extendQuillSelectionToMarkRange(quill, name, target.lastSelection);
      if (nextRange) {
        target.lastSelection = nextRange;
      }
    });
    return this;
  }

  setNode(name: string | any, attributes?: Record<string, any>, disableCopyAttrib?: boolean) {
    this.steps.push((quill, target) => {
      // Opaque block handle returned by `adapter.createNode(pos)` for UI toolbar pre-selection
      if (typeof name === "object" && name !== null && "__quillLineIndex" in name) {
        return;
      }

      const typeName = typeof name === "string" ? name : name?.name;
      if (!typeName) return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      setQuillBlockType(quill, range, typeName, attributes ?? {}, Boolean(disableCopyAttrib));
    });
    return this;
  }

  setMeta(key: string, value: any) {
    this.meta.set(key, value);
    return this;
  }

  clearNodes() {
    this.steps.push((quill, target) => {
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      clearQuillBlockFormats(quill, range);
    });
    return this;
  }

  isNodeTogglable(
    typeOrName: string | any,
    toggleTypeOrName: string | any,
    _attributes?: Record<string, any>,
  ): boolean {
    if (!this.target.quill) return false;
    const name = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    const toggleName =
      typeof toggleTypeOrName === "string" ? toggleTypeOrName : toggleTypeOrName?.name;
    const textBlocks = new Set(["paragraph", "heading", "codeBlock"]);
    return Boolean(name && toggleName && textBlocks.has(name) && textBlocks.has(toggleName));
  }

  toggleNode(
    typeOrName: string | any,
    toggleTypeOrName: string | any,
    attributes?: Record<string, any>,
  ) {
    const name = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    const toggleName =
      typeof toggleTypeOrName === "string" ? toggleTypeOrName : toggleTypeOrName?.name;

    this.steps.push((quill, target) => {
      if (!name || !toggleName) return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      const active = isQuillFeatureActive(quill, range, name, attributes);
      if (active) {
        setQuillBlockType(quill, range, toggleName, attributes ?? {}, true);
      } else {
        setQuillBlockType(quill, range, name, attributes ?? {}, false);
      }
    });
    return this;
  }

  selectTextblockEnd() {
    this.steps.push((quill, target) => {
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      const [line, offset] = quill.getLine(range.index + range.length);
      if (!line) return;
      const lineStart = range.index + range.length - offset;
      const lineLen = typeof line.length === "function" ? Math.max(0, line.length() - 1) : 0;
      const nextIndex = lineStart + lineLen;
      quill.setSelection(nextIndex, 0, "silent");
      target.lastSelection = { index: nextIndex, length: 0 };
    });
    return this;
  }

  setTextSelection(from: number, to: number) {
    this.steps.push((quill, target) => {
      const maxLen = Math.max(0, quill.getLength() - 1);
      const safeFrom = Math.max(0, Math.min(from, maxLen));
      const safeTo = Math.max(safeFrom, Math.min(to, maxLen));
      quill.setSelection(safeFrom, safeTo - safeFrom, "silent");
      target.lastSelection = { index: safeFrom, length: safeTo - safeFrom };
    });
    return this;
  }

  setNodeSelection(position: number) {
    this.steps.push((quill, target) => {
      const maxLen = Math.max(0, quill.getLength() - 1);
      const clamped = Math.max(0, Math.min(position, maxLen));
      quill.setSelection(clamped, 0, "silent");
      target.lastSelection = { index: clamped, length: 0 };
    });
    return this;
  }

  liftListItem(_typeOrName: string | any) {
    this.steps.push((quill, target) => {
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      liftQuillListItem(quill, range);
    });
    return this;
  }

  lift(typeOrName: string | any) {
    const typeName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((quill, target) => {
      if (!typeName) return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      if (typeName === "blockquote") {
        quill.formatLine(range.index, range.length, "blockquote", false, "user");
        return;
      }
      if (
        (typeName === "bulletList" || typeName === "orderedList" || typeName === "taskList") &&
        isQuillFeatureActive(quill, range, typeName)
      ) {
        liftQuillListItem(quill, range);
      }
    });
    return this;
  }

  isWrapTogglable(typeOrName: string | any, _attributes?: Record<string, any>): boolean {
    if (!this.target.quill) return false;
    const typeName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    return typeName === "blockquote";
  }

  isListTogglable(
    listTypeOrName: string | any,
    _itemTypeOrName: string | any,
    _keepMarks?: boolean,
    _attributes?: Record<string, any>,
  ): boolean {
    if (!this.target.quill) return false;
    const listName = typeof listTypeOrName === "string" ? listTypeOrName : listTypeOrName?.name;
    return listName === "bulletList" || listName === "orderedList" || listName === "taskList";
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
    const typeName = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    this.steps.push((quill, target) => {
      if (typeName !== "blockquote") return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      quill.formatLine(range.index, range.length, "blockquote", true, "user");
    });
    return this;
  }

  toggleList(
    listTypeOrName: string | any,
    _itemTypeOrName: string | any,
    _keepMarks?: boolean,
    attributes?: Record<string, any>,
  ) {
    const listName = typeof listTypeOrName === "string" ? listTypeOrName : listTypeOrName?.name;
    this.steps.push((quill, target) => {
      if (!listName) return;
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      toggleQuillList(quill, range, listName, attributes);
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
    if (!this.target.quill) return false;
    const range = getQuillEffectiveRange(this.target.quill, this.target.lastSelection);
    return canSetQuillTextAlign(this.target.quill, range, align);
  }

  setTextAlign(align: TextAlign) {
    this.steps.push((quill, target) => {
      const range = getQuillEffectiveRange(quill, target.lastSelection);
      setQuillTextAlign(quill, range, align);
    });
    return this;
  }

  commit(): boolean {
    const quill = this.target.quill;
    if (!quill) return false;
    try {
      for (const step of this.steps) {
        step(quill, this.target);
      }
      const liveSel = quill.getSelection();
      if (liveSel) {
        this.target.lastSelection = liveSel;
      }
      this.onCommitted?.(this.meta);
      return true;
    } catch (error) {
      console.error("[quill-transaction]:", error);
      return false;
    } finally {
      this.pendingLinkHref = null;
    }
  }
}
