import { EventEmitter } from "@/libs/event-emitter";
import type { EditorCursorCoord } from "@/hooks/tiptap-legacy/use-cursor-visibility";
import {
  RichTextAdapter,
  type RichTextEngineAdapter,
  type RichTextEventMap,
  type RichTextNodeWrapper,
  type SupportedEngineType,
} from "../richtext-adapter";
import type { EditorFactoryOptions, RichTextEditorFactory } from "../richtext-factory";
import type { RichTextTransaction } from "../richtext-transaction";
import {
  canSetQuillMark,
  createQuillClipboardMatchers,
  exportQuillSemanticHTML,
  getQuillEffectiveRange,
  isQuillFeatureActive,
  QUILL_BLOCK_FORMAT_KEYS,
  QUILL_SUPPORTED_EXTENSIONS,
  QUILL_SUPPORTED_MARKS,
  QUILL_SUPPORTED_NODES,
  type QuillDeltaLike,
  type QuillInstanceLike,
  type QuillRangeLike,
} from "./quill-formats";
import { QuillTransaction } from "./quill-transaction";

export type QuillEditorOptions = EditorFactoryOptions & {
  initialContent?: string | QuillDeltaLike;
  editable?: boolean;
};

/**
 * Controller holding Quill's live instance once mounted on the client, along with
 * SSR/pre-mount `pendingHTML` / `pendingDelta` and `lastSelection` so runtime HTML
 * content transfer works seamlessly before and after mount.
 */
export interface QuillEditorController {
  quill: QuillInstanceLike | null;
  pendingHTML: string | null;
  pendingDelta: QuillDeltaLike | null;
  lastSelection: QuillRangeLike | null;
  editable: boolean;
}

/**
 * Factory method to instantiate a native Quill v2 controller wrapped in `RichTextAdapter`.
 */
export const createQuillEditor = (
  options?: QuillEditorOptions,
): { editor: QuillEditorController; adapter: RichTextAdapter } => {
  const eventBus = options?.eventBus ?? new EventEmitter<RichTextEventMap>();

  const initial = options?.initialContent;
  const controller: QuillEditorController = {
    quill: null,
    pendingHTML: typeof initial === "string" ? initial : null,
    pendingDelta:
      initial && typeof initial === "object" && "ops" in initial && Array.isArray(initial.ops)
        ? initial
        : null,
    lastSelection: { index: 0, length: 0 },
    editable: options?.editable ?? true,
  };

  const adapter = createRichTextWrapper(controller, eventBus);
  eventBus.emit("create", { editor: controller });
  return { editor: controller, adapter };
};

/**
 * Wraps a native Quill v2 instance (`QuillEditorController`) into `RichTextEngineAdapter`.
 * Preserves Quill's own Parchment blots, Delta model, History, Clipboard, and Keyboard modules.
 */
class QuillAdapter implements RichTextEngineAdapter {
  private destroyed = false;

  get engine(): SupportedEngineType {
    return "quill";
  }

  get editor(): QuillEditorController | null {
    return this.destroyed ? null : this.controller;
  }

  constructor(
    private readonly controller: QuillEditorController,
    private readonly eventBus?: EventEmitter<RichTextEventMap>,
  ) {}

  updateEditor(props: any): void {
    if (this.destroyed) return;
    if (props && typeof props === "object") {
      if ("editable" in props && typeof props.editable === "boolean") {
        this.controller.editable = props.editable;
        this.controller.quill?.enable(props.editable);
      }
      if ("getContents" in props && "setContents" in props) {
        this.controller.quill = props as QuillInstanceLike;
      } else if ("quill" in props) {
        this.controller.quill = props.quill as QuillInstanceLike | null;
      }
    }
    this.eventBus?.emit("transaction", { editor: this.controller });
    this.eventBus?.emit("selectionUpdate", { editor: this.controller });
  }

  createTransaction(): RichTextTransaction {
    if (this.destroyed) {
      throw new Error("The quill editor has been destroyed!");
    }
    return new QuillTransaction(this.controller, () => {
      if (this.controller.quill) {
        this.controller.pendingDelta = this.controller.quill.getContents();
        this.controller.pendingHTML = null;
      }
      this.eventBus?.emit("transaction", { editor: this.controller });
      this.eventBus?.emit("selectionUpdate", { editor: this.controller });
      this.eventBus?.emit("update", { editor: this.controller });
    });
  }

  isExtensionAvailable(extensionNames: string | string[]): boolean {
    const names = Array.isArray(extensionNames) ? extensionNames : [extensionNames];
    return names.some((name) => QUILL_SUPPORTED_EXTENSIONS.has(name));
  }

  isEditable(): boolean {
    if (this.destroyed) return false;
    return this.controller.quill ? this.controller.quill.isEnabled() : this.controller.editable;
  }

  isFocus(): boolean {
    return this.destroyed || !this.controller.quill ? false : this.controller.quill.hasFocus();
  }

  isNodeTypeSelected(types: string[]): boolean {
    if (this.destroyed || !this.controller.quill) return false;
    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    return types.some((t) => isQuillFeatureActive(this.controller.quill!, range, t));
  }

  isNodeTypeActive(name: string | null, attributes?: {}): boolean {
    if (this.destroyed || !this.controller.quill) return false;
    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    return isQuillFeatureActive(this.controller.quill, range, name, attributes);
  }

  isNodeTypeInSchema(typeName: string): boolean {
    return QUILL_SUPPORTED_NODES.has(typeName);
  }

  isMarkInSchema(markName: string): boolean {
    return QUILL_SUPPORTED_MARKS.has(markName);
  }

  isMarkActive(name: string | null, attributes?: {}): boolean {
    if (this.destroyed || !this.controller.quill) return false;
    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    return isQuillFeatureActive(this.controller.quill, range, name, attributes);
  }

  findNodePosition(node: any): number | null {
    if (this.destroyed || !this.controller.quill || !node) return null;
    try {
      const idx = this.controller.quill.getIndex(node);
      return typeof idx === "number" && Number.isFinite(idx) ? idx : null;
    } catch {
      return null;
    }
  }

  getSelectionMarkTypeList(): readonly any[] {
    if (this.destroyed || !this.controller.quill) return [];
    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    const formats = this.controller.quill.getFormat(range.index, range.length);
    return Object.entries(formats)
      .filter(([key, val]) => !QUILL_BLOCK_FORMAT_KEYS.has(key) && Boolean(val))
      .map(([name, val]) => {
        if (name === "background") return { type: { name: "highlight" }, attrs: { color: val } };
        if (name === "script") {
          return { type: { name: val === "super" ? "superscript" : "subscript" }, attrs: {} };
        }
        if (name === "link") return { type: { name: "link" }, attrs: { href: val } };
        return { type: { name }, attrs: {} };
      });
  }

  getMarkTypeInSchema(markName: string) {
    return QUILL_SUPPORTED_MARKS.has(markName) ? { name: markName } : undefined;
  }

  getSelectionAttributes(typeOrName: string | any) {
    if (this.destroyed || !this.controller.quill) return {};
    const name = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    if (!name) return {};

    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    const formats = this.controller.quill.getFormat(range.index, range.length);

    if (name === "link") {
      return typeof formats.link === "string" ? { href: formats.link } : {};
    }
    if (name === "highlight") {
      return typeof formats.background === "string" ? { color: formats.background } : {};
    }
    if (name === "heading") {
      return formats.header
        ? { level: Number(formats.header), textAlign: formats.align ?? null }
        : {};
    }
    if (name === "paragraph") {
      return { textAlign: formats.align ?? null };
    }
    if (name === "taskItem") {
      return formats.list === "checked" || formats.list === "unchecked"
        ? { checked: formats.list === "checked" }
        : {};
    }
    return {};
  }

  getSelectionType(): "inline" | "block" | "unknown" {
    if (this.destroyed || !this.controller.quill) return "unknown";
    return "inline";
  }

  getSelectionNodes(): RichTextNodeWrapper {
    if (this.destroyed || !this.controller.quill) {
      return { getChildren: () => [], getLength: () => 0 };
    }
    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    const lines = this.controller.quill.getLines(range.index, Math.max(1, range.length));
    return {
      getChildren: () =>
        lines.map((line: any) => ({
          getChildren: () => [],
          getLength: () => (typeof line?.length === "function" ? line.length() : 0),
        })),
      getLength: () => lines.length,
    };
  }

  isMarkSetable(markName: string | any): boolean {
    if (this.destroyed || !this.controller.quill) return false;
    const name = typeof markName === "string" ? markName : markName?.name;
    if (!name) return false;
    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    return canSetQuillMark(this.controller.quill, range, name);
  }

  isNodeSetable(nodeName: string | any, _attributes?: {}): boolean {
    if (this.destroyed || !this.controller.quill) return false;
    const name = typeof nodeName === "string" ? nodeName : nodeName?.name;
    return name === "paragraph" || name === "heading" || name === "codeBlock";
  }

  getSelection(): { from: number; to: number; isEmpty: boolean; $anchor?: any } {
    if (this.destroyed || !this.controller.quill) {
      return { from: 0, to: 0, isEmpty: true, $anchor: null };
    }
    const range = getQuillEffectiveRange(this.controller.quill, this.controller.lastSelection);
    const [line] = this.controller.quill.getLine(range.index);
    return {
      from: range.index,
      to: range.index + range.length,
      isEmpty: range.length === 0,
      $anchor: {
        node: (_depth?: number) => line ?? null,
      },
    };
  }

  getCursorCoord(): EditorCursorCoord {
    const fallback: EditorCursorCoord = { left: 0, right: 0, top: 0, bottom: 0 };
    if (this.destroyed || !this.controller.quill || !this.isFocus()) {
      return fallback;
    }
    const range = this.controller.quill.getSelection();
    if (!range) return fallback;
    try {
      const bounds = this.controller.quill.getBounds(range.index, range.length);
      if (!bounds) return fallback;
      const rootRect = this.controller.quill.root.getBoundingClientRect();
      return {
        left: rootRect.left + bounds.left,
        right: rootRect.left + bounds.right,
        top: rootRect.top + bounds.top,
        bottom: rootRect.top + bounds.bottom,
      };
    } catch {
      return fallback;
    }
  }

  createNode(pos: number, _atNode?: any) {
    if (this.destroyed || !this.controller.quill) return null;
    return { __quillLineIndex: pos };
  }

  undoable(): boolean {
    if (this.destroyed || !this.controller.quill) return false;
    return (this.controller.quill.history?.stack?.undo?.length ?? 0) > 0;
  }

  redoable(): boolean {
    if (this.destroyed || !this.controller.quill) return false;
    return (this.controller.quill.history?.stack?.redo?.length ?? 0) > 0;
  }

  undo(): boolean {
    if (!this.undoable() || !this.controller.quill) return false;
    this.controller.quill.history.undo();
    this.controller.pendingDelta = this.controller.quill.getContents();
    this.eventBus?.emit("transaction", { editor: this.controller });
    this.eventBus?.emit("selectionUpdate", { editor: this.controller });
    this.eventBus?.emit("update", { editor: this.controller });
    return true;
  }

  redo(): boolean {
    if (!this.redoable() || !this.controller.quill) return false;
    this.controller.quill.history.redo();
    this.controller.pendingDelta = this.controller.quill.getContents();
    this.eventBus?.emit("transaction", { editor: this.controller });
    this.eventBus?.emit("selectionUpdate", { editor: this.controller });
    this.eventBus?.emit("update", { editor: this.controller });
    return true;
  }

  getHTML(): string {
    if (this.destroyed) return "";
    if (this.controller.quill) {
      return exportQuillSemanticHTML(this.controller.quill);
    }
    return this.controller.pendingHTML ?? "";
  }

  setContentFromHTML(htmlContent: string): void {
    if (this.destroyed) return;
    this.controller.pendingHTML = htmlContent;
    this.controller.pendingDelta = null;

    if (this.controller.quill) {
      const delta = this.controller.quill.clipboard.convert({ html: htmlContent });
      this.controller.quill.setContents(delta, "silent");
      this.controller.quill.history.clear();
      this.controller.pendingDelta = this.controller.quill.getContents();
      this.controller.pendingHTML = null;
      this.controller.lastSelection = { index: 0, length: 0 };
      this.eventBus?.emit("transaction", { editor: this.controller });
      this.eventBus?.emit("selectionUpdate", { editor: this.controller });
    }
    this.eventBus?.emit("update", { editor: this.controller });
  }

  getInternalContent(): QuillDeltaLike {
    if (this.destroyed) return { ops: [] };
    if (this.controller.quill) {
      return this.controller.quill.getContents();
    }
    return this.controller.pendingDelta ?? { ops: [{ insert: "\n" }] };
  }

  setInternalContent(content: any): void {
    if (this.destroyed) return;
    if (typeof content === "string") {
      this.setContentFromHTML(content);
      return;
    }
    const delta: QuillDeltaLike | null =
      content && typeof content === "object" && "ops" in content && Array.isArray(content.ops)
        ? content
        : Array.isArray(content)
          ? { ops: content }
          : null;
    if (!delta) return;

    this.controller.pendingDelta = delta;
    this.controller.pendingHTML = null;

    if (this.controller.quill) {
      this.controller.quill.setContents(delta, "silent");
      this.controller.quill.history.clear();
      this.controller.lastSelection = { index: 0, length: 0 };
      this.eventBus?.emit("transaction", { editor: this.controller });
      this.eventBus?.emit("selectionUpdate", { editor: this.controller });
    }
    this.eventBus?.emit("update", { editor: this.controller });
  }

  destroy(): void {
    this.destroyed = true;
    this.controller.quill = null;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

const createRichTextWrapper = (
  controller: QuillEditorController,
  eventBus: EventEmitter<RichTextEventMap> = new EventEmitter<RichTextEventMap>(),
): RichTextAdapter => {
  return new RichTextAdapter(new QuillAdapter(controller, eventBus), eventBus);
};

export const quillEditorFactory: RichTextEditorFactory<QuillEditorOptions> = {
  name: "quill",
  createEditor(options?: QuillEditorOptions) {
    return createQuillEditor(options);
  },
};

/**
 * Mounts a stock Quill v2 instance on the client (SSR-safe dynamic import),
 * configures Quill's native clipboard matchers for cross-editor HTML transfer,
 * hydrates any pending HTML/Delta content, and forwards Quill events to `RichTextAdapter`.
 */
export async function mountQuillEditor(
  adapter: RichTextAdapter,
  controller: QuillEditorController,
  containerEl: HTMLElement,
): Promise<() => void> {
  const quillModule = await import("quill");
  const QuillClass = (quillModule as any).default ?? quillModule;
  const DeltaClass = QuillClass.import("delta");

  containerEl.innerHTML = "";
  const mountNode = document.createElement("div");
  containerEl.appendChild(mountNode);

  const quill: QuillInstanceLike = new QuillClass(mountNode, {
    readOnly: !controller.editable,
    modules: {
      toolbar: false,
      history: {
        delay: 500,
        maxStack: 100,
        userOnly: false,
      },
      clipboard: {
        matchers: createQuillClipboardMatchers(DeltaClass),
      },
    },
  });

  // Keep Quill's own native `.ql-editor` DOM and add only the app layout class
  quill.root.classList.add("richtxt-editor");
  quill.root.setAttribute("autocapitalize", "off");
  quill.root.setAttribute("autocorrect", "off");
  quill.root.setAttribute("spellcheck", "false");
  quill.root.setAttribute("aria-label", "Main content area, start typing to enter text.");

  // Hydrate initial content from pending HTML (e.g. runtime switchEditor transfer) or Delta
  if (controller.pendingHTML !== null) {
    const delta = quill.clipboard.convert({ html: controller.pendingHTML });
    quill.setContents(delta, "silent");
    quill.history.clear();
    controller.pendingHTML = null;
    controller.pendingDelta = quill.getContents();
  } else if (controller.pendingDelta !== null) {
    quill.setContents(controller.pendingDelta, "silent");
    quill.history.clear();
  }

  controller.quill = quill;
  controller.lastSelection = { index: 0, length: 0 };
  adapter.updateEditor(quill);

  const handleTextChange = (_delta: any, _oldDelta: any, source: string) => {
    controller.pendingDelta = quill.getContents();
    adapter.emit("transaction", { editor: controller });
    adapter.emit("selectionUpdate", { editor: controller });
    if (source !== "silent") {
      adapter.emit("update", { editor: controller });
    }
  };

  const handleSelectionChange = (range: QuillRangeLike | null, oldRange: QuillRangeLike | null) => {
    if (range) {
      controller.lastSelection = range;
    }
    adapter.emit("selectionUpdate", { editor: controller });
    if (range && !oldRange) {
      adapter.emit("focus", { editor: controller });
    } else if (!range && oldRange) {
      adapter.emit("blur", { editor: controller });
    }
  };

  quill.on("text-change", handleTextChange);
  quill.on("selection-change", handleSelectionChange);
  adapter.emit("mount", { editor: controller });

  return () => {
    adapter.emit("unmount", { editor: controller });
    quill.off("text-change", handleTextChange);
    quill.off("selection-change", handleSelectionChange);
    if (controller.quill === quill) {
      controller.pendingHTML = exportQuillSemanticHTML(quill);
      controller.pendingDelta = quill.getContents();
      controller.quill = null;
    }
    containerEl.innerHTML = "";
  };
}
