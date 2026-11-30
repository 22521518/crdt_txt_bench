import { Node, Schema } from "@tiptap/pm/model"
import { NodeSelection, TextSelection, AllSelection } from "@tiptap/pm/state"
import { Editor, type EditorOptions } from "@tiptap/react"

// import { handleMobileEnter } from "./handle-mobile-enter"
// const mobileEnterPluginKey = new PluginKey("reactMobileEnter")
import type { RichTextEditorFactory, EditorFactoryOptions } from "@/adapters/richtext-factory"
import { type RichTextAdapter, type SupportedEngineType } from "@/adapters/richtext-adapter"
import { TiptapTransaction } from "./tiptap-transaction"

import defaultContent from "./data/content.json"
import { RichTextSingleton } from "@/hooks/richtext-singleton"
import { getDefaultExtensions } from "../_tiptaps"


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
 * Wraps a Tiptap Editor instance into a standardized RichTextWrapper.
 */

// class TiptapAdapter extends RichTextAdapter {
//   // private callbacks: { [key: string]: Array<(...args: any[]) => void> } = {}
//   get engine(): SupportedEngineType { return 'tiptap' }
//   get editor() { return this.internalEditor }
//   constructor(private readonly internalEditor: Editor | null) { super() }
// }

const createTiptapRichTextAdapter = (
  editor: Editor | null
): RichTextAdapter => {
  return {
    editor: editor,
    engine: 'tiptap',
    createTransaction() {
      if (!editor) throw new Error("The tiptap editor is not initialized yet!")
      return new TiptapTransaction(editor)
    },

    isExtensionAvailable(extensionNames: string | string[]) {
      if (!editor) return false
      const names = Array.isArray(extensionNames) ? extensionNames : [extensionNames]
      const found = names.some((name) => editor.extensionManager.extensions.some((ext) => ext.name === name))
      if (!found) console.warn(`None of the extensions [${names.join(", ")}] were found in the editor schema. Ensure they are included in the editor configuration.`)
      return found
    },

    isFocus() { return editor && editor.view ? editor.view.hasFocus() : false; },
    isEditable() { return editor?.isEditable ?? false },

    isNodeTypeSelected(types: string[]) {
      if (!editor || !editor.state.selection) return false
      if (editor.state.selection.empty) return false
      const selection = editor.state.selection
      if (selection instanceof NodeSelection) return selection.node ? types.includes(selection.node.type.name) : false
      return false
    },

    isNodeTypeInSchema(typeName: string) { return editor?.schema ? !!editor.schema.spec.nodes.get(typeName) : false },
    isMarkInSchema(markName: string) { return editor?.schema ? !!editor.schema.spec.marks.get(markName) : false },
    isNodeTypeActive(name: string | null, attributes?: {}) { return (name ? editor?.isActive(name, attributes) : editor?.isActive(attributes ?? {})) ?? false },
    isMarkActive(name: string | null, attributes?: {}) { return (name ? editor?.isActive(name, attributes) : editor?.isActive(attributes ?? {})) ?? false },

    findNodePosition(node: any) {
      if (!editor || !editor.state?.doc) return null
      if (node === undefined || node === null) return null
      let foundPos = -1
      let foundNode: Node | null = null

      editor.state.doc.descendants((currentNode, pos) => {
        if (currentNode === node) {
          foundPos = pos
          foundNode = currentNode
          return false
        }
        return true
      })

      if (foundPos !== -1 && foundNode !== null) return foundPos
      return null
    },

    getSelectionMarkTypeList() { return editor?.state.storedMarks ?? [] },
    getMarkTypeInSchema(markName: string) { return editor?.schema.marks[markName] },
    getSelectionAttributes(typeOrName: string | any) {
      if (!editor) return {}
      const schemaType = getSchemaTypeNameByName(
        typeof typeOrName === "string" ? typeOrName : typeOrName.name,
        editor.state.schema
      )
      if (schemaType === "node") return getSelectionNodeTypeAttributes(editor, typeOrName)
      if (schemaType === "mark") return getSelectionMarkAttributes(editor, typeOrName)
      return {}
    },

    getSelectionType() {
      if (editor?.view?.state?.selection instanceof TextSelection) return "inline"
      if (editor?.view?.state?.selection instanceof NodeSelection) return "block"
      if (editor?.view?.state?.selection instanceof AllSelection) return "block"
      return "unknown"
    },
    getSelectionNodes() {
      if (editor?.view?.state?.selection instanceof NodeSelection) return createRichTextNodeWrapper(editor.view.state.selection.node)
      return { getChildren() { return [] }, getLength() { return 0 } }
    },

    isMarkSetable(markName: string | any) { return editor?.can().setMark(markName) ?? false },
    isNodeSetable(nodeName: string | any, attributes?: {}) { return editor?.can().setNode(nodeName, attributes) ?? false },
    // toggleSelectionWithMark(markName: string | any, attributes?: {}) { return editor?.chain().focus().toggleMark(markName, attributes).run() ?? false },

    getSelection() {
      if (!editor) return { from: 0, to: 0, isEmpty: true, $anchor: null }
      const { from, to, empty, $anchor } = editor.state.selection
      return { from, to, isEmpty: empty, $anchor }
    },
    getCursorCoord() {
      if (!editor || !this.isFocus() || !editor.view) { return { left: 0, right: 0, top: 0, bottom: 0 } }
      return editor.view.coordsAtPos(editor.state.selection.from)
    },

    createNode(pos: number, atNode?: any) { return NodeSelection.create(atNode ?? editor?.state.doc, pos) },

    undoable() { return editor?.can().undo() ?? false },
    redoable() { return editor?.can().redo() ?? false },
    undo() { return editor?.chain().focus().undo().run() ?? false },
    redo() { return editor?.chain().focus().redo().run() ?? false },

    getHTML() { return editor?.getHTML() ?? "" },
    setContentFromHTML(htmlContent: string) { editor?.commands.setContent(htmlContent) },
    getInternalContent() { return editor?.getJSON() ?? { type: "doc", content: [] } },
    setInternalContent(content: any) { editor?.commands.setContent(content) },

    on(event: string, callback: (...args: any[]) => void) { editor?.on(event as any, callback) },
    off(event: string, callback: (...args: any[]) => void) { editor?.off(event as any, callback) },

    // doBeforeMount() { },
    // mount(element: HTMLElement) {
    //   if (!editor || editor.isDestroyed) return
    //   if (editor.view?.dom?.parentNode) {
    //     element.append(...editor.view.dom.parentNode.childNodes)
    //     editor.setOptions({ element })
    //     editor.createNodeViews()
    //   } else {
    //     editor.mount(element)
    //   }
    // },

    // doAfterMount() {
    //   if (!editor || editor.isDestroyed) return
    //   editor.registerPlugin(
    //     new Plugin({
    //       key: mobileEnterPluginKey,
    //       props: { handleDOMEvents: { beforeinput: (_view, event) => handleMobileEnter(editor, event) } },
    //     })
    //   )
    // },

    // doBeforeUnmount() {
    //   if (!editor?.isDestroyed) {
    //     editor?.unregisterPlugin(mobileEnterPluginKey)
    //     editor?.view?.setProps({ nodeViews: {} })
    //   }
    // },

    // unmount() {
    //   if (!editor || editor.isDestroyed) return
    //   try {
    //     if (!editor.view?.dom?.parentNode) return
    //     const newElement = document.createElement("div")
    //     newElement.append(...editor.view.dom.parentNode.childNodes)
    //     editor.setOptions({ element: newElement })
    //   } catch {
    //     // do nothing
    //   }
    // },

    // doAfterUnmount() { },

    destroy() { editor?.destroy() },
    isDestroyed() { return !editor || editor.isDestroyed },
  }
}

/**
 * Factory method to instantiate a Tiptap editor wrapped in RichTextWrapper.
 */
export const createTiptapEditorAdapter = (options?: TiptapEditorOptions): { editor: Editor, adapter: RichTextAdapter } => {
  // console.log(options?.initialContent)
  const editor = new Editor({
    extensions: options?.extensions ?? getDefaultExtensions(),
    content: options?.initialContent ?? defaultContent,
    editorProps: {
      ...getDefaultEditorProps(),
      ...options?.editorProps,
      attributes: {
        ...getDefaultEditorProps().attributes,
        ...options?.editorProps?.attributes,
      },
    },
    ...options,
  })

  const adapter = createTiptapRichTextAdapter(editor)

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

RichTextSingleton.registerDefaultFactory(tiptapEditorFactory)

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
