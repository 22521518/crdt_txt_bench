import type React from "react";
import {
  createEditor,
  Editor as SlateEditor,
  Element as SlateElement,
  Range as SlateRange,
  Transforms,
  type Descendant,
} from "slate";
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
import type { Content, RichTextTransaction } from "../richtext-transaction";
import type { Extensions } from "../_tiptaps";
import defaultContent from "../tiptaps/data/content.json";
import {
  canSlateSetMark,
  createDefaultElementOverrides,
  createResolvedPosShim,
  createSlateRenderersFromSchema,
  findSlateNodeAtPos,
  findSlateNodePos,
  getSlateSelectionMarkAttributes,
  getSlateSelectionNodeAttributes,
  htmlToSlateNodes,
  isSlateActive,
  posToSlatePoint,
  prosemirrorJSONToSlate,
  slateNodesToHTML,
  slatePointToPos,
  slateToProsemirrorJSON,
  type ProseMirrorElementOverride,
  type ProseMirrorMappedElement,
  type ProseMirrorMarkOverride,
} from "./_prosemirror";
import {
  createTiptapKeyDownHandler,
  resolveSlateTiptapConfig,
  withTiptapExtensions,
  type SlateTiptapEditor,
} from "./_tiptaps";
import { SlateTransaction } from "./slate-transaction";

export type SlateEditorOptions = EditorFactoryOptions & {
  initialContent?: Content;
  extensions?: Extensions;
  editable?: boolean;
  disableCollaboration?: boolean;
  elementOverrides?: Record<string, ProseMirrorElementOverride>;
  markOverrides?: Record<string, ProseMirrorMarkOverride>;
};

export interface SlateEditableBridgeProps {
  initialValue: Descendant[];
  renderElement: ReturnType<typeof createSlateRenderersFromSchema>["renderElement"];
  renderLeaf: ReturnType<typeof createSlateRenderersFromSchema>["renderLeaf"];
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  onChange: (value: Descendant[]) => void;
  onFocus: (event: React.FocusEvent<HTMLElement>) => void;
  onBlur: (event: React.FocusEvent<HTMLElement>) => void;
}

/**
 * Factory method to instantiate a Slate editor configured with the Tiptap/ProseMirror
 * schema and extensions, wrapped in `RichTextAdapter`.
 */
export const createSlateEditor = (
  options?: SlateEditorOptions,
): { editor: SlateTiptapEditor; adapter: RichTextAdapter } => {
  const eventBus = options?.eventBus ?? new EventEmitter<RichTextEventMap>();
  const tiptapConfig = resolveSlateTiptapConfig(
    options?.extensions,
    options?.disableCollaboration ?? false,
  );

  const baseEditor = withReact(createEditor());
  const editor = withTiptapExtensions(baseEditor, tiptapConfig);
  editor.children = parseInitialSlateContent(options?.initialContent, editor);
  if (editor.children.length > 0 && !editor.selection) {
    const start = SlateEditor.start(editor, [0]);
    editor.selection = { anchor: start, focus: start };
  }

  const adapter = createRichTextWrapper(editor, eventBus, options?.editable ?? true);
  eventBus.emit("create", { editor });
  return { editor, adapter };
};

/**
 * Wraps a Slate editor instance into a `RichTextEngineAdapter` for the `RichTextAdapter` facade.
 */
class SlateAdapter implements RichTextEngineAdapter {
  private readonly supportedExtensions: string[];
  private editable: boolean;
  private destroyed = false;

  get engine(): SupportedEngineType {
    return "slate";
  }

  get editor(): SlateTiptapEditor | null {
    return this.destroyed ? null : this.internalEditorState;
  }

  constructor(
    private internalEditorState: SlateTiptapEditor,
    private readonly eventBus?: EventEmitter<RichTextEventMap>,
    editable: boolean = true,
  ) {
    this.editable = editable;
    this.supportedExtensions = [...internalEditorState.tiptapConfig.supportedExtensions];
  }

  updateEditor(props: any): void {
    if (this.destroyed) return;
    if (props && typeof props === "object") {
      if ("editable" in props && typeof props.editable === "boolean") {
        this.editable = props.editable;
      }
      if ("children" in props && "apply" in props) {
        this.internalEditorState = props as SlateTiptapEditor;
      } else if ("editor" in props && props.editor && "children" in props.editor) {
        this.internalEditorState = props.editor as SlateTiptapEditor;
      }
    }
    this.eventBus?.emit("transaction", { editor: this.internalEditorState });
    this.eventBus?.emit("selectionUpdate", { editor: this.internalEditorState });
  }

  createTransaction(): RichTextTransaction {
    if (this.destroyed || !this.internalEditorState) {
      throw new Error("The slate editor is not initialized or has been destroyed!");
    }
    return new SlateTransaction(this.internalEditorState, () => {
      this.eventBus?.emit("transaction", { editor: this.internalEditorState });
      this.eventBus?.emit("selectionUpdate", { editor: this.internalEditorState });
      this.eventBus?.emit("update", { editor: this.internalEditorState });
    });
  }

  isExtensionAvailable(extensionNames: string | string[]): boolean {
    const names = Array.isArray(extensionNames) ? extensionNames : [extensionNames];
    return names.some((name) => this.supportedExtensions.includes(name));
  }

  isEditable(): boolean {
    return !this.destroyed && this.editable;
  }

  isFocus(): boolean {
    if (this.destroyed || !this.internalEditorState) return false;
    try {
      return ReactEditor.isFocused(this.internalEditorState as unknown as ReactEditor);
    } catch {
      return false;
    }
  }

  isNodeTypeSelected(types: string[]): boolean {
    if (this.destroyed || !this.internalEditorState.selection) return false;
    const entries = Array.from(
      SlateEditor.nodes(this.internalEditorState, {
        at: this.internalEditorState.selection,
        match: (n) =>
          !SlateEditor.isEditor(n) &&
          SlateElement.isElement(n) &&
          types.includes((n as unknown as ProseMirrorMappedElement).type),
      }),
    );
    return entries.length > 0;
  }

  isNodeTypeInSchema(typeName: string): boolean {
    return Boolean(this.internalEditorState?.schema.nodes[typeName]);
  }

  isMarkInSchema(markName: string): boolean {
    return Boolean(this.internalEditorState?.schema.marks[markName]);
  }

  isNodeTypeActive(name: string | null, attributes?: {}): boolean {
    if (this.destroyed || !this.internalEditorState) return false;
    return isSlateActive(this.internalEditorState, this.internalEditorState.schema, name, attributes);
  }

  isMarkActive(name: string | null, attributes?: {}): boolean {
    if (this.destroyed || !this.internalEditorState) return false;
    return isSlateActive(this.internalEditorState, this.internalEditorState.schema, name, attributes);
  }

  findNodePosition(node: any): number | null {
    if (this.destroyed || !this.internalEditorState) return null;
    return findSlateNodePos(this.internalEditorState, node);
  }

  getSelectionMarkTypeList(): readonly any[] {
    if (this.destroyed || !this.internalEditorState?.selection) return [];
    const marks = (SlateEditor.marks(this.internalEditorState) ?? {}) as Record<string, any>;
    return Object.entries(marks)
      .filter(([key, val]) => key !== "text" && Boolean(val))
      .map(([name, val]) => ({
        type: this.internalEditorState.schema.marks[name] ?? { name },
        attrs: typeof val === "object" && val !== null ? val : {},
      }));
  }

  getMarkTypeInSchema(markName: string) {
    return this.internalEditorState?.schema.marks[markName];
  }

  getSelectionAttributes(typeOrName: string | any) {
    if (this.destroyed || !this.internalEditorState) return {};
    const name = typeof typeOrName === "string" ? typeOrName : typeOrName?.name;
    if (!name) return {};
    if (this.internalEditorState.schema.nodes[name]) {
      return getSlateSelectionNodeAttributes(this.internalEditorState, name);
    }
    if (this.internalEditorState.schema.marks[name]) {
      return getSlateSelectionMarkAttributes(this.internalEditorState, name);
    }
    return {};
  }

  getSelectionType(): "inline" | "block" | "unknown" {
    if (this.destroyed || !this.internalEditorState?.selection) return "unknown";
    const selection = this.internalEditorState.selection;
    if (SlateRange.isCollapsed(selection)) return "inline";

    const [anchorBlock] = SlateEditor.above(this.internalEditorState, {
      at: selection.anchor,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SlateEditor.isBlock(this.internalEditorState, n),
    }) ?? [null];

    const [focusBlock] = SlateEditor.above(this.internalEditorState, {
      at: selection.focus,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        SlateEditor.isBlock(this.internalEditorState, n),
    }) ?? [null];

    if (anchorBlock && anchorBlock === focusBlock) return "inline";
    return "block";
  }

  getSelectionNodes(): RichTextNodeWrapper {
    if (this.destroyed || !this.internalEditorState?.selection) {
      return { getChildren: () => [], getLength: () => 0 };
    }
    const entries = Array.from(
      SlateEditor.nodes(this.internalEditorState, {
        at: this.internalEditorState.selection,
        match: (n) =>
          !SlateEditor.isEditor(n) &&
          SlateElement.isElement(n) &&
          SlateEditor.isBlock(this.internalEditorState, n),
        mode: "highest",
      }),
    );
    if (entries.length === 0) {
      return { getChildren: () => [], getLength: () => 0 };
    }
    return createSlateNodeWrapper(entries[0][0]);
  }

  isMarkSetable(markName: string | any): boolean {
    if (this.destroyed || !this.internalEditorState) return false;
    const name = typeof markName === "string" ? markName : markName?.name;
    return name ? canSlateSetMark(this.internalEditorState, this.internalEditorState.schema, name) : false;
  }

  isNodeSetable(nodeName: string | any, _attributes?: {}): boolean {
    if (this.destroyed || !this.internalEditorState?.selection) return false;
    const name = typeof nodeName === "string" ? nodeName : nodeName?.name;
    const nodeType = name ? this.internalEditorState.schema.nodes[name] : undefined;
    if (!nodeType || !nodeType.isTextblock) return false;
    return true;
  }

  getSelection(): { from: number; to: number; isEmpty: boolean; $anchor?: any } {
    if (this.destroyed || !this.internalEditorState?.selection) {
      return { from: 0, to: 0, isEmpty: true, $anchor: null };
    }
    const selection = this.internalEditorState.selection;
    const [start, end] = SlateRange.edges(selection);
    const from = slatePointToPos(this.internalEditorState, start);
    const to = slatePointToPos(this.internalEditorState, end);
    const $anchor = createResolvedPosShim(this.internalEditorState, selection.anchor);
    return {
      from,
      to,
      isEmpty: SlateRange.isCollapsed(selection),
      $anchor,
    };
  }

  getCursorCoord(): EditorCursorCoord {
    const fallback: EditorCursorCoord = { left: 0, right: 0, top: 0, bottom: 0 };
    if (this.destroyed || !this.internalEditorState?.selection || !this.isFocus()) {
      return fallback;
    }
    try {
      const domRange = ReactEditor.toDOMRange(
        this.internalEditorState as unknown as ReactEditor,
        this.internalEditorState.selection,
      );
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
    if (this.destroyed || !this.internalEditorState) return null;
    const found = findSlateNodeAtPos(this.internalEditorState, pos);
    return found ? { pos, node: found.node, path: found.path } : null;
  }

  undoable(): boolean {
    return !this.destroyed && (this.internalEditorState?.canUndo() ?? false);
  }

  redoable(): boolean {
    return !this.destroyed && (this.internalEditorState?.canRedo() ?? false);
  }

  undo(): boolean {
    if (this.destroyed || !this.internalEditorState) return false;
    const result = this.internalEditorState.undo();
    if (result) {
      this.eventBus?.emit("transaction", { editor: this.internalEditorState });
      this.eventBus?.emit("selectionUpdate", { editor: this.internalEditorState });
      this.eventBus?.emit("update", { editor: this.internalEditorState });
    }
    return result;
  }

  redo(): boolean {
    if (this.destroyed || !this.internalEditorState) return false;
    const result = this.internalEditorState.redo();
    if (result) {
      this.eventBus?.emit("transaction", { editor: this.internalEditorState });
      this.eventBus?.emit("selectionUpdate", { editor: this.internalEditorState });
      this.eventBus?.emit("update", { editor: this.internalEditorState });
    }
    return result;
  }

  getHTML(): string {
    if (this.destroyed || !this.internalEditorState) return "";
    return slateNodesToHTML(this.internalEditorState.children, this.internalEditorState.schema);
  }

  setContentFromHTML(htmlContent: string): void {
    if (this.destroyed || !this.internalEditorState) return;
    const nextNodes = htmlToSlateNodes(htmlContent, this.internalEditorState.schema);
    replaceSlateDocument(this.internalEditorState, nextNodes);
    this.eventBus?.emit("update", { editor: this.internalEditorState });
  }

  getInternalContent() {
    if (this.destroyed || !this.internalEditorState) {
      return { type: "doc", content: [] };
    }
    return slateToProsemirrorJSON(this.internalEditorState.children);
  }

  setInternalContent(content: any): void {
    if (this.destroyed || !this.internalEditorState) return;
    const nextNodes = parseInitialSlateContent(content, this.internalEditorState);
    replaceSlateDocument(this.internalEditorState, nextNodes);
    this.eventBus?.emit("update", { editor: this.internalEditorState });
  }

  destroy(): void {
    this.destroyed = true;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

const createRichTextWrapper = (
  editorState: SlateTiptapEditor,
  eventBus: EventEmitter<RichTextEventMap> = new EventEmitter<RichTextEventMap>(),
  editable: boolean = true,
): RichTextAdapter => {
  return new RichTextAdapter(new SlateAdapter(editorState, eventBus, editable), eventBus);
};

/**
 * Concrete factory implementing `RichTextEditorFactory` for Slate.
 */
export const slateEditorFactory: RichTextEditorFactory<SlateEditorOptions> = {
  name: "slate",
  createEditor(options?: SlateEditorOptions) {
    return createSlateEditor(options);
  },
};

RichTextSingleton.registerDefaultFactory(slateEditorFactory);

/**
 * Helper to bind a `<Slate>` + `<Editable>` React view to a `RichTextAdapter` and `SlateTiptapEditor`,
 * preserving exact ProseMirror DOM rendering, Tiptap keymaps, and adapter event emission.
 */
export function createSlateEditableBridge(
  adapter: RichTextAdapter,
  editor: SlateTiptapEditor,
  options?: Pick<SlateEditorOptions, "elementOverrides" | "markOverrides">,
): SlateEditableBridgeProps {
  const { renderElement, renderLeaf } = createSlateRenderersFromSchema({
    schema: editor.schema,
    elementOverrides: {
      ...createDefaultElementOverrides(editor),
      ...(options?.elementOverrides ?? {}),
    },
    markOverrides: options?.markOverrides,
  });

  const emitUpdates = () => {
    adapter.emit("transaction", { editor });
    adapter.emit("selectionUpdate", { editor });
  };

  const onKeyDown = createTiptapKeyDownHandler(editor, emitUpdates);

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

function parseInitialSlateContent(
  content: Content | Descendant[] | undefined,
  editor: SlateTiptapEditor,
): Descendant[] {
  const raw = content === undefined ? defaultContent : content;

  if (typeof raw === "string") {
    return htmlToSlateNodes(raw, editor.schema);
  }

  if (Array.isArray(raw) && raw.length > 0 && "children" in raw[0]) {
    return raw as Descendant[];
  }

  return prosemirrorJSONToSlate(raw);
}

function replaceSlateDocument(editor: SlateTiptapEditor, nextNodes: Descendant[]): void {
  const safeNodes =
    nextNodes.length > 0
      ? nextNodes
      : prosemirrorJSONToSlate(null);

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

  // Reset position cursor if needed
  if (!editor.selection && editor.children.length > 0) {
    Transforms.select(editor, posToSlatePoint(editor, 0));
  }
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

RichTextSingleton.registerDefaultFactory(slateEditorFactory)