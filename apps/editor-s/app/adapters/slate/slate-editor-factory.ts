import type React from "react";
import {
  createEditor,
  Editor as SlateEditor,
  Element as SlateElement,
  Range as SlateRange,
  type Descendant,
} from "slate";
import { HistoryEditor, withHistory } from "slate-history";
import { ReactEditor, withReact } from "slate-react";
import { EventEmitter } from "@/libs/event-emitter";
import { RichTextSingleton } from "@/hooks/richtext-singleton";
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
  canSetSlateMark,
  createNativeSlateKeyDownHandler,
  createNativeSlateRenderers,
  isSlateFeatureActive,
  replaceSlateDocument,
  withRichTextSlate,
} from "./slate-commands";
import { deserializeHTMLToSlate, serializeSlateToHTML } from "./slate-html";
import { SlateTransaction } from "./slate-transaction";
import {
  createEmptyParagraph,
  SLATE_SUPPORTED_EXTENSIONS,
  SLATE_SUPPORTED_MARKS,
  SLATE_SUPPORTED_NODES,
  toSlateElementType,
  type SlateCustomEditor,
  type SlateCustomElement,
} from "./slate-types";

export type { SlateCustomEditor } from "./slate-types";

export type SlateEditorOptions = EditorFactoryOptions & {
  initialContent?: string | Descendant[];
  editable?: boolean;
};

export interface SlateEditableBridgeProps {
  initialValue: Descendant[];
  renderElement: ReturnType<typeof createNativeSlateRenderers>["renderElement"];
  renderLeaf: ReturnType<typeof createNativeSlateRenderers>["renderLeaf"];
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  onChange: (value: Descendant[]) => void;
  onFocus: (event: React.FocusEvent<HTMLElement>) => void;
  onBlur: (event: React.FocusEvent<HTMLElement>) => void;
}

/**
 * Factory method to instantiate a native Slate editor (`withRichTextSlate(withHistory(withReact(createEditor())))`)
 * wrapped in `RichTextAdapter`.
 */
export const createSlateEditor = (
  options?: SlateEditorOptions,
): { editor: SlateCustomEditor; adapter: RichTextAdapter } => {
  const eventBus = options?.eventBus ?? new EventEmitter<RichTextEventMap>();
  const editor = withRichTextSlate(
    withHistory(withReact(createEditor())) as SlateCustomEditor,
  );

  editor.children = parseInitialSlateContent(options?.initialContent);
  if (editor.children.length > 0 && !editor.selection) {
    const start = SlateEditor.start(editor, [0]);
    editor.selection = { anchor: start, focus: start };
  }

  const adapter = createRichTextWrapper(editor, eventBus, options?.editable ?? true);
  eventBus.emit("create", { editor });
  return { editor, adapter };
};

/**
 * Wraps a native Slate editor instance into `RichTextEngineAdapter` for the `RichTextAdapter` facade.
 * Preserves Slate's own document tree (`Descendant[]`), `slate-history`, and React rendering model.
 */
class SlateAdapter implements RichTextEngineAdapter {
  private editable: boolean;
  private destroyed = false;

  get engine(): SupportedEngineType {
    return "slate";
  }

  get editor(): SlateCustomEditor | null {
    return this.destroyed ? null : this.slateEditor;
  }

  constructor(
    private slateEditor: SlateCustomEditor,
    private readonly eventBus?: EventEmitter<RichTextEventMap>,
    editable: boolean = true,
  ) {
    this.editable = editable;
  }

  updateEditor(props: any): void {
    if (this.destroyed) return;
    if (props && typeof props === "object") {
      if ("editable" in props && typeof props.editable === "boolean") {
        this.editable = props.editable;
      }
      if ("children" in props && "apply" in props) {
        this.slateEditor = props as SlateCustomEditor;
      } else if ("editor" in props && props.editor && "children" in props.editor) {
        this.slateEditor = props.editor as SlateCustomEditor;
      }
    }
    this.eventBus?.emit("transaction", { editor: this.slateEditor });
    this.eventBus?.emit("selectionUpdate", { editor: this.slateEditor });
  }

  createTransaction(): RichTextTransaction {
    if (this.destroyed || !this.slateEditor) {
      throw new Error("The slate editor is not initialized or has been destroyed!");
    }
    return new SlateTransaction(this.slateEditor, () => {
      this.eventBus?.emit("transaction", { editor: this.slateEditor });
      this.eventBus?.emit("selectionUpdate", { editor: this.slateEditor });
      this.eventBus?.emit("update", { editor: this.slateEditor });
    });
  }

  isExtensionAvailable(extensionNames: string | string[]): boolean {
    const names = Array.isArray(extensionNames) ? extensionNames : [extensionNames];
    return names.some((name) => SLATE_SUPPORTED_EXTENSIONS.has(name));
  }

  isEditable(): boolean {
    return !this.destroyed && this.editable;
  }

  isFocus(): boolean {
    if (this.destroyed || !this.slateEditor) return false;
    try {
      return ReactEditor.isFocused(this.slateEditor);
    } catch {
      return false;
    }
  }

  isNodeTypeSelected(types: string[]): boolean {
    if (this.destroyed || !this.slateEditor.selection) return false;
    const slateTypes = new Set(
      types.map(toSlateElementType).filter((t): t is NonNullable<typeof t> => t !== null),
    );
    if (slateTypes.size === 0) return false;

    const [match] = SlateEditor.nodes(this.slateEditor, {
      at: this.slateEditor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        slateTypes.has((n as SlateCustomElement).type),
    });
    return Boolean(match);
  }

  isNodeTypeInSchema(typeName: string): boolean {
    return SLATE_SUPPORTED_NODES.has(typeName);
  }

  isMarkInSchema(markName: string): boolean {
    return SLATE_SUPPORTED_MARKS.has(markName);
  }

  isNodeTypeActive(name: string | null, attributes?: {}): boolean {
    if (this.destroyed || !this.slateEditor) return false;
    return isSlateFeatureActive(this.slateEditor, name, attributes);
  }

  isMarkActive(name: string | null, attributes?: {}): boolean {
    if (this.destroyed || !this.slateEditor) return false;
    return isSlateFeatureActive(this.slateEditor, name, attributes);
  }

  findNodePosition(node: any): number | null {
    if (this.destroyed || !this.slateEditor || !node) return null;
    const topIndex = this.slateEditor.children.indexOf(node);
    return topIndex >= 0 ? topIndex : null;
  }

  getSelectionMarkTypeList(): readonly any[] {
    if (this.destroyed || !this.slateEditor.selection) return [];
    const marks = (SlateEditor.marks(this.slateEditor) ?? {}) as Record<string, any>;
    return Object.entries(marks)
      .filter(([key, val]) => key !== "text" && Boolean(val))
      .map(([name, val]) => ({
        type: { name },
        attrs:
          name === "highlight" && typeof val === "string"
            ? { color: val }
            : typeof val === "object" && val !== null
              ? val
              : {},
      }));
  }

  getMarkTypeInSchema(markName: string) {
    return SLATE_SUPPORTED_MARKS.has(markName) ? { name: markName } : undefined;
  }

  getSelectionAttributes(typeOrName: string | any) {
    if (this.destroyed || !this.slateEditor.selection) return {};
    const name = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    if (!name) return {};

    if (SLATE_SUPPORTED_MARKS.has(name)) {
      const marks = (SlateEditor.marks(this.slateEditor) ?? {}) as Record<string, any>;
      const val = marks[name];
      if (!val) return {};
      if (name === "highlight" && typeof val === "string") return { color: val };
      if (typeof val === "object" && val !== null) return { ...val };
      return {};
    }

    const slateType = toSlateElementType(name);
    if (slateType) {
      const [match] = SlateEditor.nodes(this.slateEditor, {
        at: this.slateEditor.selection,
        match: (n) =>
          !SlateEditor.isEditor(n) &&
          SlateElement.isElement(n) &&
          (n as SlateCustomElement).type === slateType,
      });
      if (!match) return {};
      const el = match[0] as SlateCustomElement;
      if (el.type === "heading") return { level: el.level, textAlign: el.align ?? null };
      if (el.type === "paragraph") return { textAlign: el.align ?? null };
      if (el.type === "task-item") return { checked: el.checked };
      if (el.type === "code-block") return { language: el.language ?? null };
    }

    return {};
  }

  getSelectionType(): "inline" | "block" | "unknown" {
    if (this.destroyed || !this.slateEditor.selection) return "unknown";
    return "inline";
  }

  getSelectionNodes(): RichTextNodeWrapper {
    if (this.destroyed || !this.slateEditor.selection) {
      return { getChildren: () => [], getLength: () => 0 };
    }
    const topIdx = this.slateEditor.selection.anchor.path[0];
    const topNode = this.slateEditor.children[topIdx];
    return topNode ? createSlateNodeWrapper(topNode) : { getChildren: () => [], getLength: () => 0 };
  }

  isMarkSetable(markName: string | any): boolean {
    if (this.destroyed || !this.slateEditor) return false;
    const name = typeof markName === "string" ? markName : markName?.name;
    return Boolean(name && SLATE_SUPPORTED_MARKS.has(name) && canSetSlateMark(this.slateEditor, name));
  }

  isNodeSetable(nodeName: string | any, _attributes?: {}): boolean {
    if (this.destroyed || !this.slateEditor.selection) return false;
    const name = typeof nodeName === "string" ? nodeName : nodeName?.name;
    const slateType = toSlateElementType(name ?? "");
    return slateType === "paragraph" || slateType === "heading" || slateType === "code-block";
  }

  getSelection(): { from: number; to: number; isEmpty: boolean; $anchor?: any } {
    if (this.destroyed || !this.slateEditor.selection) {
      return { from: 0, to: 0, isEmpty: true, $anchor: null };
    }
    const selection = this.slateEditor.selection;
    const topIdx = selection.anchor.path[0] ?? 0;
    const topNode = this.slateEditor.children[topIdx] ?? null;

    return {
      from: selection.anchor.offset,
      to: selection.focus.offset,
      isEmpty: SlateRange.isCollapsed(selection),
      $anchor: {
        node: (_depth?: number) => topNode,
      },
    };
  }

  getCursorCoord(): EditorCursorCoord {
    const fallback: EditorCursorCoord = { left: 0, right: 0, top: 0, bottom: 0 };
    if (this.destroyed || !this.slateEditor.selection || !this.isFocus()) {
      return fallback;
    }
    try {
      const domRange = ReactEditor.toDOMRange(this.slateEditor, this.slateEditor.selection);
      const rect = domRange.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    } catch {
      return fallback;
    }
  }

  createNode(pos: number, _atNode?: any) {
    if (this.destroyed || !this.slateEditor) return null;
    if (pos < 0 || pos >= this.slateEditor.children.length) return null;
    return { __slateBlockIndex: pos, node: this.slateEditor.children[pos] };
  }

  undoable(): boolean {
    return !this.destroyed && (this.slateEditor.history?.undos?.length ?? 0) > 0;
  }

  redoable(): boolean {
    return !this.destroyed && (this.slateEditor.history?.redos?.length ?? 0) > 0;
  }

  undo(): boolean {
    if (!this.undoable()) return false;
    HistoryEditor.undo(this.slateEditor);
    this.eventBus?.emit("transaction", { editor: this.slateEditor });
    this.eventBus?.emit("selectionUpdate", { editor: this.slateEditor });
    this.eventBus?.emit("update", { editor: this.slateEditor });
    return true;
  }

  redo(): boolean {
    if (!this.redoable()) return false;
    HistoryEditor.redo(this.slateEditor);
    this.eventBus?.emit("transaction", { editor: this.slateEditor });
    this.eventBus?.emit("selectionUpdate", { editor: this.slateEditor });
    this.eventBus?.emit("update", { editor: this.slateEditor });
    return true;
  }

  getHTML(): string {
    if (this.destroyed || !this.slateEditor) return "";
    return serializeSlateToHTML(this.slateEditor.children);
  }

  setContentFromHTML(htmlContent: string): void {
    if (this.destroyed || !this.slateEditor) return;
    const nextNodes = deserializeHTMLToSlate(htmlContent);
    HistoryEditor.withoutSaving(this.slateEditor, () => {
      replaceSlateDocument(this.slateEditor, nextNodes);
    });
    this.slateEditor.history.undos = [];
    this.slateEditor.history.redos = [];
    this.eventBus?.emit("transaction", { editor: this.slateEditor });
    this.eventBus?.emit("selectionUpdate", { editor: this.slateEditor });
    this.eventBus?.emit("update", { editor: this.slateEditor });
  }

  getInternalContent(): Descendant[] {
    if (this.destroyed || !this.slateEditor) return [];
    return this.slateEditor.children;
  }

  setInternalContent(content: any): void {
    if (this.destroyed || !this.slateEditor) return;
    if (typeof content === "string") {
      this.setContentFromHTML(content);
      return;
    }
    const nextNodes = parseInitialSlateContent(content);
    HistoryEditor.withoutSaving(this.slateEditor, () => {
      replaceSlateDocument(this.slateEditor, nextNodes);
    });
    this.slateEditor.history.undos = [];
    this.slateEditor.history.redos = [];
    this.eventBus?.emit("transaction", { editor: this.slateEditor });
    this.eventBus?.emit("selectionUpdate", { editor: this.slateEditor });
    this.eventBus?.emit("update", { editor: this.slateEditor });
  }

  destroy(): void {
    this.destroyed = true;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

const createRichTextWrapper = (
  editor: SlateCustomEditor,
  eventBus: EventEmitter<RichTextEventMap> = new EventEmitter<RichTextEventMap>(),
  editable: boolean = true,
): RichTextAdapter => {
  return new RichTextAdapter(new SlateAdapter(editor, eventBus, editable), eventBus);
};

export const slateEditorFactory: RichTextEditorFactory<SlateEditorOptions> = {
  name: "slate",
  createEditor(options?: SlateEditorOptions) {
    return createSlateEditor(options);
  },
};

RichTextSingleton.registerDefaultFactory(slateEditorFactory);

/**
 * Binds a native `<Slate>` + `<Editable>` React view to a `RichTextAdapter` and `SlateCustomEditor`.
 */
export function createSlateEditableBridge(
  adapter: RichTextAdapter,
  editor: SlateCustomEditor,
): SlateEditableBridgeProps {
  const { renderElement, renderLeaf } = createNativeSlateRenderers(editor);

  const emitUpdates = () => {
    adapter.emit("transaction", { editor });
    adapter.emit("selectionUpdate", { editor });
  };

  const onKeyDown = createNativeSlateKeyDownHandler(editor, emitUpdates);

  const onChange = (_value: Descendant[]) => {
    const hasDocumentChange = editor.operations.some((op) => op.type !== "set_selection");
    emitUpdates();
    if (hasDocumentChange) {
      adapter.emit("update", { editor });
    }
  };

  const onFocus = (event: React.FocusEvent<HTMLElement>) => {
    adapter.emit("focus", { editor, event: event.nativeEvent });
  };

  const onBlur = (event: React.FocusEvent<HTMLElement>) => {
    adapter.emit("blur", { editor, event: event.nativeEvent });
  };

  return {
    initialValue: editor.children,
    renderElement,
    renderLeaf,
    onKeyDown,
    onChange,
    onFocus,
    onBlur,
  };
}

function parseInitialSlateContent(content: unknown): Descendant[] {
  if (content === undefined || content === null || content === "") {
    return [createEmptyParagraph()];
  }
  if (typeof content === "string") {
    return deserializeHTMLToSlate(content);
  }
  if (Array.isArray(content) && content.length > 0 && typeof content[0] === "object" && content[0] !== null && "children" in content[0]) {
    return content as Descendant[];
  }
  return [createEmptyParagraph()];
}

function createSlateNodeWrapper(node: Descendant): RichTextNodeWrapper {
  if (!SlateElement.isElement(node)) {
    return {
      getChildren: () => [],
      getLength: () => ("text" in node ? node.text.length : 0),
    };
  }
  return {
    getChildren: () => node.children.map((child) => createSlateNodeWrapper(child)),
    getLength: () => node.children.length,
  };
}
