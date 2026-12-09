import type { EditorView } from "prosemirror-view"
import { type Node, type Schema } from "prosemirror-model"
import { AllSelection, EditorState, NodeSelection, Plugin, TextSelection, Transaction } from "prosemirror-state"
import { baseKeymap, chainCommands, setBlockType, toggleMark } from "prosemirror-commands"
import { reactKeys } from "@handlewithcare/react-prosemirror"
import { history, redo, redoDepth, undo, undoDepth } from 'prosemirror-history'
import { keymap } from "@tiptap/pm/keymap"
import { liftListItem, sinkListItem, splitListItem } from "@tiptap/pm/schema-list"
import { dropCursor } from "@tiptap/pm/dropcursor"
import { gapCursor } from "@tiptap/pm/gapcursor"


import type { EditorFactoryOptions } from "@/adapters/richtext-factory"
import {
  RichTextAdapter,
  type RichTextEngineAdapter,
  type RichTextEventMap,
  type SupportedEngineType,
} from "@/adapters/richtext-adapter"
import type { Content, RichTextTransaction } from "@/adapters/richtext-transaction"
import { createDocument } from "./document.util"
import type { EditorCursorCoord } from "@/hooks/tiptap-legacy/use-cursor-visibility"
import { ProseMirrorTransaction } from "./prosemirror-transaction"
import { getProsemirrorPropsFromTiptapLegacy } from "../_tiptaps"
import { getHTMLFromFragment, getMarkType, getNodeType, getSchemaTypeNameByName, getSelectionMarkAttributes, getSelectionNodeTypeAttributes, isActive, isFragment } from "./schema-model.util"
import { EventEmitter } from "@/libs/event-emitter"
import { canSetMark } from "./schema-rule.util"

type ProsemirrorEditorOptions = EditorFactoryOptions & {
  initialContent?: any
  setAsSingleton?: boolean
}

/**
 * Factory method to instantiate a Prosemirror editor wrapped in RichTextWrapper.
 */
export const createProsemirrorEditor = (options?: ProsemirrorEditorOptions): { editor: EditorState, adapter: RichTextAdapter } => {
  const eventBus = options?.eventBus ?? new EventEmitter<RichTextEventMap>()
  const { schema: tiptapSchema } = getProsemirrorPropsFromTiptapLegacy()
  // because the fallback when create docs disable the collab extension so the prosemirro-model have to be reset
  const { doc: initialDoc, newSchema } = createProsemirrorDocument(options?.initialContent, tiptapSchema, [])
  const plugins = createStandaloneProsemirrorPlugins(newSchema)
  const state = EditorState.create({ doc: initialDoc, schema: newSchema, plugins });
  const adapter = createRichTextWrapper(state, eventBus)
  eventBus.emit("create", { editor: state })
  return { editor: state, adapter }
}


/**
 * Wraps a ProseMirror Editor instance into a RichTextEngineAdapter for the RichTextAdapter facade.
 */

class ProseMirrorAdapter implements RichTextEngineAdapter {
  // private callbacks: { [key: string]: Array<(...args: any[]) => void> } = {}
  private internalEditorView: EditorView | null = null
  private supportedExtensions: string[]
  get engine(): SupportedEngineType { return 'prosemirror' }
  get editor() { return this.internalEditorState }

  constructor(
    private internalEditorState: EditorState | null, // initialize with the state constructor, but this will change during editing based on view manipulation
    private readonly eventBus?: EventEmitter<RichTextEventMap>,
  ) {
    this.supportedExtensions = ["textAlign"]
  }

  updateEditor(props: any) {
    this.internalEditorView = props
    this.internalEditorState = this.internalEditorView?.state ?? null
    this.eventBus?.emit("transaction", { editor: this.internalEditorState })
    this.eventBus?.emit("selectionUpdate", { editor: this.internalEditorState })
  }
  createTransaction(): RichTextTransaction {
    if (!this.internalEditorView) throw new Error("The prosemirror editor view is not initialized yet!")
    return new ProseMirrorTransaction(this.internalEditorView, (transaction) => {
      this.internalEditorState = this.internalEditorView?.state ?? this.internalEditorState
      this.eventBus?.emit("transaction", { editor: this.internalEditorState, transaction })
      this.eventBus?.emit("selectionUpdate", { editor: this.internalEditorState, transaction })
      if (transaction.docChanged) {
        this.eventBus?.emit("update", { editor: this.internalEditorState, transaction })
      }
    })
  }

  isExtensionAvailable(extensionNames: string | string[]): boolean { return this.supportedExtensions.filter(ext => typeof extensionNames === "string" ? ext === extensionNames : extensionNames.filter(e => e === ext)).length > 0 }

  isFocus(): boolean { return this.internalEditorView ? this.internalEditorView.hasFocus() : false }
  isEditable(): boolean { return this.internalEditorView ? this.internalEditorView.editable : false; }

  isNodeTypeSelected(types: string[]): boolean {
    if (!this.internalEditorView || !this.internalEditorView.state.selection) return false
    if (this.internalEditorView.state.selection.empty) return false
    const selection = this.internalEditorView.state.selection
    if (selection instanceof NodeSelection) return selection.node ? types.includes(selection.node.type.name) : false
    return false
  }

  isNodeTypeInSchema(typeName: string): boolean { return this.internalEditorView ? !!this.internalEditorView.state.schema.spec.nodes.get(typeName) : false }
  isMarkInSchema(markName: string): boolean { return this.internalEditorView ? !!this.internalEditorView.state.schema.spec.marks.get(markName) : false }
  isNodeTypeActive(name: string | null, attributes?: {}) { return this.internalEditorView ? isActive(this.internalEditorView.state, name, attributes) : false }
  isMarkActive(name: string | null, attributes?: {}) { return this.internalEditorView ? isActive(this.internalEditorView.state, name, attributes) : false }

  findNodePosition(node: any): number | null {
    if (!this.internalEditorView || !this.internalEditorView.state?.doc) return null
    if (node === undefined || node === null) return null
    let foundPos = -1
    let foundNode: Node | null = null

    this.internalEditorView.state.doc.descendants((currentNode, pos) => {
      if (currentNode === node) {
        foundPos = pos
        foundNode = currentNode
        return false
      }
      return true
    })

    if (foundPos !== -1 && foundNode !== null) return foundPos
    return null
  }
  getSelectionMarkTypeList(): readonly any[] { return this.internalEditorView?.state.storedMarks ?? [] }
  getMarkTypeInSchema(markName: string) { return this.internalEditorView?.state?.schema.marks[markName] }
  getSelectionAttributes(typeOrName: string | any) {
    if (!this.internalEditorView?.state) return {}
    const schemaType = getSchemaTypeNameByName(
      typeof typeOrName === "string" ? typeOrName : typeOrName.name,
      this.internalEditorView?.state.schema
    )
    if (schemaType === "node") return getSelectionNodeTypeAttributes(this.internalEditorView?.state ?? null, typeOrName)
    if (schemaType === "mark") return getSelectionMarkAttributes(this.internalEditorView?.state ?? null, typeOrName)
    return {}
  }

  getSelectionType() {
    if (this.internalEditorView?.state?.selection instanceof TextSelection) return "inline"
    if (this.internalEditorView?.state?.selection instanceof NodeSelection) return "block"
    if (this.internalEditorView?.state?.selection instanceof AllSelection) return "block"
    return "unknown"
  }
  getSelectionNodes() {
    if (this.internalEditorView?.state?.selection instanceof NodeSelection) return createRichTextNodeWrapper(this.internalEditorView.state.selection.node)
    return { getChildren() { return [] }, getLength() { return 0 } }
  }

  isMarkSetable(markName: string | any): boolean { return this.internalEditorView ? canSetMark(this.internalEditorView.state, getMarkType(markName, this.internalEditorView.state.schema)) : false }
  isNodeSetable(nodeName: string | any, attributes?: {}): boolean {
    if (!this.internalEditorView) return false
    const state = this.internalEditorView.state
    const type = getNodeType(nodeName, state.schema)
    if (!type.isTextblock) { console.warn('[prosemirror-tiptap warn]: Currently "setNode()" only supports text block nodes.'); return false }
    let attributesToCopy: Record<string, any> | undefined = {}
    if (state.selection.$anchor.sameParent(state.selection.$head))
      attributesToCopy = state.selection.$anchor.parent.attrs

    let setBlockTypeCommand = setBlockType(type, { ...attributesToCopy, ...attributes })
    if (setBlockTypeCommand(state, undefined)) return true
    // Check the second time because of something stuck in there
    return setBlockTypeCommand(state.apply(this.createTransaction().clearNodes().currentTransaction), undefined)
  }
  // toggleSelectionWithMark(markName: string | any, attributes?: {}): boolean { throw new Error("Function not implemented.") }
  getSelection(): { from: number; to: number; isEmpty: boolean; $anchor?: any } {
    if (!this.internalEditorView) return { from: 0, to: 0, isEmpty: true, $anchor: null }
    const { from, to, empty, $anchor } = this.internalEditorView.state.selection
    return { from, to, isEmpty: empty, $anchor }
  }
  getCursorCoord(): EditorCursorCoord {
    if (!this.internalEditorView || !this.isFocus()) { return { left: 0, right: 0, top: 0, bottom: 0 } }
    return this.internalEditorView.coordsAtPos(this.internalEditorView.state.selection.from)
  }

  createNode(pos: number, atNode?: any) { return NodeSelection.create(atNode ?? this.internalEditorView?.state.doc, pos) }

  undoable() { return this.internalEditorView ? undoDepth(this.internalEditorView.state) > 0 : false }
  redoable() { return this.internalEditorView ? redoDepth(this.internalEditorView.state) > 0 : false }
  undo() { if (!this.internalEditorView) return false; return undo(this.internalEditorView.state, this.internalEditorView.dispatch) }
  redo() { if (!this.internalEditorView) return false; return redo(this.internalEditorView.state, this.internalEditorView.dispatch) }


  getHTML() {
    const state = this.internalEditorView?.state ?? this.internalEditorState
    return state ? getHTMLFromFragment(state.doc.content, state.schema) : ""
  }
  setContentFromHTML(htmlContent: string) {
    if (this.internalEditorView) {
      this.insertContentAtPosition({ from: 0, to: this.internalEditorView.state.tr.doc.content.size }, htmlContent)
      return
    }
    if (!this.internalEditorState) return
    const nextDoc = createDocument(htmlContent, this.internalEditorState.schema, {}, { errorOnInvalidContent: false })
    const tr = this.internalEditorState.tr.replaceWith(0, this.internalEditorState.doc.content.size, nextDoc.content)
    this.internalEditorState = this.internalEditorState.apply(tr)
  }
  getInternalContent() {
    const state = this.internalEditorView?.state ?? this.internalEditorState
    return state?.doc.toJSON()
  }
  setInternalContent(content: any) {
    if (this.internalEditorView) {
      this.insertContentAtPosition({ from: 0, to: this.internalEditorView.state.tr.doc.content.size }, content)
      return
    }
    if (!this.internalEditorState) return
    const nextDoc = createDocument(content, this.internalEditorState.schema, {}, { errorOnInvalidContent: false })
    const tr = this.internalEditorState.tr.replaceWith(0, this.internalEditorState.doc.content.size, nextDoc.content)
    this.internalEditorState = this.internalEditorState.apply(tr)
  }

  // mount (element: HTMLElement) { if (typeof document === 'undefined') throw new Error(`[prosemirror-tiptap error]: The editor cannot be mounted because there is no 'document' defined in this environment.`,) }
  // unmount () { throw new Error("Function not implemented.") }
  destroy() { this.internalEditorView?.destroy() }
  isDestroyed(): boolean { return this.internalEditorView?.isDestroyed ?? false }
  /**
   * This get from the @tiptap/core/src/commands/insertContentAt
   * @param position 
   * @param content 
   */
  private insertContentAtPosition(position: number | { from: number, to: number }, content: Content) {
    if (!this.internalEditorView) return
    try {
      const tr = this.createTransaction()
      tr.insertContent(content, position).commit()
    } catch (e) {
      if (
        !(e instanceof Error) ||
        !['[prosemirror-tiptap error]: Invalid JSON content', '[prosemirror-tiptap error]: Invalid HTML content'].includes(e.message)
      ) { throw e }
    }
  }
}

const createRichTextWrapper = (
  editorState: EditorState,
  eventBus: EventEmitter<RichTextEventMap> = new EventEmitter<RichTextEventMap>(),
): RichTextAdapter => {
  return new RichTextAdapter(new ProseMirrorAdapter(editorState, eventBus), eventBus)
}

// due to the injected content will break the inner model of prosemirror (handling content even if the node/mark is not defined in the content) 
function createProsemirrorDocument(content: string | Content, schema: Schema, plugins: readonly Plugin[]): { doc: Node, newSchema: Schema, newPlugins: readonly Plugin[] } {
  let doc: Node
  try {
    doc = createDocument(content, schema, {}, { errorOnInvalidContent: true, })
    return { doc, newSchema: schema, newPlugins: plugins };
  } catch (e) {
    if (!(e instanceof Error) || !['[prosemirror-tiptap error]: Invalid JSON content', '[tiptap error]: Invalid HTML content'].includes(e.message)) { throw e }
    const { schema: newSchema, plugins: newPlugins } = getProsemirrorPropsFromTiptapLegacy(true)
    doc = createDocument(content, newSchema, {}, { errorOnInvalidContent: false, })
    return { doc, newSchema, newPlugins };
  }
}

function createRichTextNodeWrapper(node: Node) {
  return {
    getChildren() { return node.children.map((child: Node) => createRichTextNodeWrapper(child)) },
    getLength() { return node.childCount },
  }
}

function createStandaloneProsemirrorPlugins(schema: Schema): Plugin[] {
  const bindings: Record<string, any> = {
    "Mod-z": undo,
    "Shift-Mod-z": redo,
    "Mod-y": redo,
  }

  if (schema.marks.bold) bindings["Mod-b"] = toggleMark(schema.marks.bold)
  if (schema.marks.italic) bindings["Mod-i"] = toggleMark(schema.marks.italic)
  if (schema.marks.underline) bindings["Mod-u"] = toggleMark(schema.marks.underline)
  if (schema.marks.code) bindings["Mod-e"] = toggleMark(schema.marks.code)
  if (schema.marks.strike) bindings["Mod-Shift-s"] = toggleMark(schema.marks.strike)
  if (schema.marks.superscript) bindings["Mod-."] = toggleMark(schema.marks.superscript)
  if (schema.marks.subscript) bindings["Mod-,"] = toggleMark(schema.marks.subscript)

  if (schema.nodes.hardBreak) {
    bindings["Shift-Enter"] = (state: EditorState, dispatch?: (tr: Transaction) => void) => {
      if (dispatch) {
        dispatch(state.tr.replaceSelectionWith(schema.nodes.hardBreak.create()).scrollIntoView())
      }
      return true
    }
  }

  const listItemTypes = [schema.nodes.listItem, schema.nodes.taskItem].filter(Boolean)
  if (listItemTypes.length > 0) {
    const splitCommands = [
      ...(schema.nodes.listItem ? [splitListItem(schema.nodes.listItem)] : []),
      ...(schema.nodes.taskItem ? [splitListItem(schema.nodes.taskItem, { checked: false })] : []),
    ]
    bindings["Enter"] = chainCommands(...splitCommands)
    bindings["Tab"] = chainCommands(...listItemTypes.map((t) => sinkListItem(t)))
    bindings["Shift-Tab"] = chainCommands(...listItemTypes.map((t) => liftListItem(t)))
  }

  return [
    history(),
    keymap(bindings),
    keymap(baseKeymap),
    dropCursor(),
    gapCursor(),
    reactKeys(),
  ]
}