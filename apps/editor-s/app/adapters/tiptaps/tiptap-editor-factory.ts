import { Node, Schema } from "@tiptap/pm/model"
import { NodeSelection, TextSelection, AllSelection } from "@tiptap/pm/state"
import { Editor, type EditorOptions } from "@tiptap/react"

// import { handleMobileEnter } from "./handle-mobile-enter"
// const mobileEnterPluginKey = new PluginKey("reactMobileEnter")
import type { RichTextEditorFactory, EditorFactoryOptions } from "@/adapters/richtext-factory"
import {
  RichTextAdapter,
  type RichTextEngineAdapter,
  type RichTextEventMap,
  type SupportedEngineType,
} from "@/adapters/richtext-adapter"
import { TiptapTransaction } from "./tiptap-transaction"
import type { RichTextTransaction } from "@/adapters/richtext-transaction"
import { RichTextSingleton } from "@/hooks/richtext-singleton"
import { getDefaultExtensions } from "../_tiptaps"
import { EventEmitter } from "@/libs/event-emitter"


type TiptapEditorOptions = Partial<Omit<EditorOptions, "content">> & EditorFactoryOptions

export function getDefaultEditorProps() {
  return {
    attributes: {
      autocomplete: "off",
      autocorrect: "off",
      autocapitalize: "off",
      "aria-label": "Main content area, start typing to enter text.",
      class: "richtxt-editor",
    },
  }
}

/**
 * Wraps a Tiptap Editor instance into a RichTextEngineAdapter for the RichTextAdapter facade.
 */
class TiptapAdapter implements RichTextEngineAdapter {
  get engine(): SupportedEngineType { return 'tiptap' }
  get editor() { return this.internalEditor }

  constructor(
    private readonly internalEditor: Editor | null,
    private readonly eventBus?: EventEmitter<RichTextEventMap>,
  ) { }

  createTransaction(): RichTextTransaction {
    if (!this.internalEditor) throw new Error("The tiptap editor is not initialized yet!")
    return new TiptapTransaction(this.internalEditor, () => {
      this.eventBus?.emit("transaction", { editor: this.internalEditor })
      this.eventBus?.emit("selectionUpdate", { editor: this.internalEditor })
      this.eventBus?.emit("update", { editor: this.internalEditor })
    })
  }

  isExtensionAvailable(extensionNames: string | string[]) {
    if (!this.internalEditor) return false
    const names = Array.isArray(extensionNames) ? extensionNames : [extensionNames]
    const found = names.some((name) => this.internalEditor!.extensionManager.extensions.some((ext) => ext.name === name))
    if (!found) console.warn(`None of the extensions [${names.join(", ")}] were found in the editor schema. Ensure they are included in the editor configuration.`)
    return found
  }

  isFocus() { return this.internalEditor && this.internalEditor.view ? this.internalEditor.view.hasFocus() : false }
  isEditable() { return this.internalEditor?.isEditable ?? false }

  isNodeTypeSelected(types: string[]) {
    if (!this.internalEditor || !this.internalEditor.state.selection) return false
    if (this.internalEditor.state.selection.empty) return false
    const selection = this.internalEditor.state.selection
    if (selection instanceof NodeSelection) return selection.node ? types.includes(selection.node.type.name) : false
    return false
  }

  isNodeTypeInSchema(typeName: string) { return this.internalEditor?.schema ? !!this.internalEditor.schema.spec.nodes.get(typeName) : false }
  isMarkInSchema(markName: string) { return this.internalEditor?.schema ? !!this.internalEditor.schema.spec.marks.get(markName) : false }
  isNodeTypeActive(name: string | null, attributes?: {}) { return (name ? this.internalEditor?.isActive(name, attributes) : this.internalEditor?.isActive(attributes ?? {})) ?? false }
  isMarkActive(name: string | null, attributes?: {}) { return (name ? this.internalEditor?.isActive(name, attributes) : this.internalEditor?.isActive(attributes ?? {})) ?? false }

  findNodePosition(node: any) {
    if (!this.internalEditor || !this.internalEditor.state?.doc) return null
    if (node === undefined || node === null) return null
    let foundPos = -1
    let foundNode: Node | null = null

    this.internalEditor.state.doc.descendants((currentNode, pos) => {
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

  getSelectionMarkTypeList() { return this.internalEditor?.state.storedMarks ?? [] }
  getMarkTypeInSchema(markName: string) { return this.internalEditor?.schema.marks[markName] }
  getSelectionAttributes(typeOrName: string | any) {
    if (!this.internalEditor) return {}
    const schemaType = getSchemaTypeNameByName(
      typeof typeOrName === "string" ? typeOrName : typeOrName.name,
      this.internalEditor.state.schema
    )
    if (schemaType === "node") return getSelectionNodeTypeAttributes(this.internalEditor, typeOrName)
    if (schemaType === "mark") return getSelectionMarkAttributes(this.internalEditor, typeOrName)
    return {}
  }

  getSelectionType() {
    if (this.internalEditor?.view?.state?.selection instanceof TextSelection) return "inline"
    if (this.internalEditor?.view?.state?.selection instanceof NodeSelection) return "block"
    if (this.internalEditor?.view?.state?.selection instanceof AllSelection) return "block"
    return "unknown"
  }
  getSelectionNodes() {
    if (this.internalEditor?.view?.state?.selection instanceof NodeSelection) return createRichTextNodeWrapper(this.internalEditor.view.state.selection.node)
    return { getChildren() { return [] }, getLength() { return 0 } }
  }

  isMarkSetable(markName: string | any) { return this.internalEditor?.can().setMark(markName) ?? false }
  isNodeSetable(nodeName: string | any, attributes?: {}) { return this.internalEditor?.can().setNode(nodeName, attributes) ?? false }
  // toggleSelectionWithMark(markName: string | any, attributes?: {}) { return this.internalEditor?.chain().focus().toggleMark(markName, attributes).run() ?? false }

  getSelection() {
    if (!this.internalEditor) return { from: 0, to: 0, isEmpty: true, $anchor: null }
    const { from, to, empty, $anchor } = this.internalEditor.state.selection
    return { from, to, isEmpty: empty, $anchor }
  }
  getCursorCoord() {
    if (!this.internalEditor || !this.isFocus() || !this.internalEditor.view) { return { left: 0, right: 0, top: 0, bottom: 0 } }
    return this.internalEditor.view.coordsAtPos(this.internalEditor.state.selection.from)
  }

  createNode(pos: number, atNode?: any) { return NodeSelection.create(atNode ?? this.internalEditor?.state.doc, pos) }

  undoable() { return this.internalEditor?.can().undo() ?? false }
  redoable() { return this.internalEditor?.can().redo() ?? false }
  undo() { return this.internalEditor?.chain().focus().undo().run() ?? false }
  redo() { return this.internalEditor?.chain().focus().redo().run() ?? false }

  getHTML() { return this.internalEditor?.getHTML() ?? "" }
  setContentFromHTML(htmlContent: string) { this.internalEditor?.commands.setContent(htmlContent) }
  getInternalContent() { return this.internalEditor?.getJSON() ?? { type: "doc", content: [] } }
  setInternalContent(content: any) { this.internalEditor?.commands.setContent(content) }

  // doBeforeMount() { }
  // mount(element: HTMLElement) {
  //   if (!this.internalEditor || this.internalEditor.isDestroyed) return
  //   if (this.internalEditor.view?.dom?.parentNode) {
  //     element.append(...this.internalEditor.view.dom.parentNode.childNodes)
  //     this.internalEditor.setOptions({ element })
  //     this.internalEditor.createNodeViews()
  //   } else {
  //     this.internalEditor.mount(element)
  //   }
  // }

  // doAfterMount() {
  //   if (!this.internalEditor || this.internalEditor.isDestroyed) return
  //   this.internalEditor.registerPlugin(
  //     new Plugin({
  //       key: mobileEnterPluginKey,
  //       props: { handleDOMEvents: { beforeinput: (_view, event) => handleMobileEnter(this.internalEditor, event) } },
  //     })
  //   )
  // }

  // doBeforeUnmount() {
  //   if (!this.internalEditor?.isDestroyed) {
  //     this.internalEditor?.unregisterPlugin(mobileEnterPluginKey)
  //     this.internalEditor?.view?.setProps({ nodeViews: {} })
  //   }
  // }

  // unmount() {
  //   if (!this.internalEditor || this.internalEditor.isDestroyed) return
  //   try {
  //     if (!this.internalEditor.view?.dom?.parentNode) return
  //     const newElement = document.createElement("div")
  //     newElement.append(...this.internalEditor.view.dom.parentNode.childNodes)
  //     this.internalEditor.setOptions({ element: newElement })
  //   } catch {
  //     // do nothing
  //   }
  // }

  // doAfterUnmount() { }

  destroy() { this.internalEditor?.destroy() }
  isDestroyed() { return !this.internalEditor || this.internalEditor.isDestroyed }
}

const createTiptapRichTextAdapter = (
  editor: Editor | null,
  eventBus: EventEmitter<RichTextEventMap> = new EventEmitter<RichTextEventMap>(),
): RichTextAdapter => {
  return new RichTextAdapter(new TiptapAdapter(editor, eventBus), eventBus)
}

/**
 * Factory method to instantiate a Tiptap editor wrapped in the RichTextAdapter facade.
 */
export const createTiptapEditorAdapter = (options?: TiptapEditorOptions): { editor: Editor, adapter: RichTextAdapter } => {
  const eventBus = options?.eventBus ?? new EventEmitter<RichTextEventMap>()
  const { eventBus: _ignoredEventBus, initialContent, ...editorOptions } = options ?? {}

  const editor = new Editor({
    extensions: editorOptions.extensions ?? getDefaultExtensions(),
    content: initialContent ?? "",
    ...editorOptions,
    editorProps: {
      ...getDefaultEditorProps(),
      ...editorOptions.editorProps,
      attributes: {
        ...getDefaultEditorProps().attributes,
        ...editorOptions.editorProps?.attributes,
      },
    },
    onCreate: (props) => {
      editorOptions.onCreate?.(props)
      eventBus.emit("create", { editor: props.editor })
    },
    onUpdate: (props) => {
      editorOptions.onUpdate?.(props)
      eventBus.emit("update", { editor: props.editor, transaction: props.transaction })
    },
    onSelectionUpdate: (props) => {
      editorOptions.onSelectionUpdate?.(props)
      eventBus.emit("selectionUpdate", { editor: props.editor, transaction: props.transaction })
    },
    onTransaction: (props) => {
      editorOptions.onTransaction?.(props)
      eventBus.emit("transaction", { editor: props.editor, transaction: props.transaction })
    },
    onFocus: (props) => {
      editorOptions.onFocus?.(props)
      eventBus.emit("focus", { editor: props.editor, event: props.event })
    },
    onBlur: (props) => {
      editorOptions.onBlur?.(props)
      eventBus.emit("blur", { editor: props.editor, event: props.event })
    },
    onDestroy: () => {
      editorOptions.onDestroy?.()
      eventBus.emit("destroy")
    },
  })

  const adapter = createTiptapRichTextAdapter(editor, eventBus)

  // if (options?.setAsSingleton) {
  //   RichTextSingleton.setInstance(adapter)
  // }

  return { editor, adapter }
}

/**
 * Concrete factory implementing RichTextEditorFactory for Tiptap.
 */
export const tiptapEditorFactory: RichTextEditorFactory<TiptapEditorOptions> = {
  name: "tiptap", createEditor(options?: TiptapEditorOptions) { return createTiptapEditorAdapter(options) },
}

// RichTextSingleton.registerDefaultFactory(tiptapEditorFactory)

function getSchemaTypeNameByName(name: string, schema: Schema) {
  if (schema.nodes[name]) return "node"
  if (schema.marks[name]) return "mark"
  return null
}

function getSelectionMarkAttributes(editor: Editor, markName: string | any) {
  if (!editor) return {}
  const type = typeof markName === "string" ? editor.state.schema.marks[markName] : markName
  if (!type) throw Error(`There is no mark type named '${markName}'. Maybe you forgot to add the extension?`)
  const { from, to, empty } = editor.state.selection
  const marks = []

  if (empty) {
    if (editor.state.storedMarks) marks.push(...editor.state.storedMarks)
    marks.push(...editor.state.selection.$head.marks())
  } else {
    editor.state.doc.nodesBetween(from, to, (node) => {
      marks.push(...node.marks)
    })
  }
  const mark = marks.find((markItem) => markItem.type.name === type.name)
  return mark ? { ...mark.attrs } : {}
}

function getSelectionNodeTypeAttributes(editor: Editor, typeName: string | any) {
  if (!editor) return {}
  const type = typeof typeName === "string" ? editor.state.schema.marks[typeName] : typeName
  if (!type) throw Error(`There is no node type named '${typeName}'. Maybe you forgot to add the extension?`)
  const { from, to } = editor.state.selection
  const nodes: Node[] = []
  editor.state.doc.nodesBetween(from, to, (n: Node) => {
    nodes.push(n)
  })
  const node = nodes.reverse().find((nodeItem) => nodeItem.type.name === type.name)
  return node ? { ...node.attrs } : {}
}

function createRichTextNodeWrapper(node: Node) {
  return {
    getChildren() { return node.children.map((child: Node) => createRichTextNodeWrapper(child)) },
    getLength() { return node.childCount },
  }
}
