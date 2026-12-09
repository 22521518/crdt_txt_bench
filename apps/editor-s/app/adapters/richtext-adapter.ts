import type { EditorCursorCoord } from "@/hooks/tiptap-legacy/use-cursor-visibility"
import type { Editor as TiptapEditor } from "@tiptap/react"
import type { EditorState as ProseMirrorEditor } from "prosemirror-state"
import type { Editor as SlateEditor } from "slate"
import type { QuillEditorController } from "./quill/quill-editor-factory"
import type { RichTextTransaction } from "./richtext-transaction"
import {
  EventEmitter,
  type CallbackFunction,
  type CallbackType,
  type EventHookHandler,
  type EventHookPhase,
  type EventProxy,
  type StringKeyOf,
} from "@/libs/event-emitter"

export interface RichTextNodeWrapper {
  getChildren: () => RichTextNodeWrapper[]
  getLength: () => number
}

export type SupportedEngineType = 'tiptap' | 'slate' | 'quill' | 'prosemirror'

export interface RichTextEventMap {
  create: [payload?: { editor: any }]
  mount: [payload?: { editor: any }]
  unmount: [payload?: { editor: any }]
  update: [payload?: { editor?: any; transaction?: any }]
  selectionUpdate: [payload?: { editor?: any; transaction?: any }]
  beforeTransaction: [payload?: { editor?: any; transaction?: any }]
  transaction: [payload?: { editor?: any; transaction?: any }]
  afterTransaction: [payload?: { transaction: RichTextTransaction; committed: boolean }]
  focus: [payload?: { editor?: any; event?: FocusEvent }]
  blur: [payload?: { editor?: any; event?: FocusEvent }]
  contentChange: [payload: { type: "html" | "internal"; content: any }]
  engineUpdate: [payload: { props: any }]
  destroy: []
  "proxy:execute": [handler: (adapter: RichTextAdapter) => void]
  "proxy:setHTML": [htmlContent: string]
  "proxy:setInternalContent": [content: any]
  "proxy:undo": []
  "proxy:redo": []
  [customEvent: string]: any[]
}

/**
 * Engine driver contract implemented by concrete editor backends (Tiptap, ProseMirror, etc.).
 * Engine adapters focus solely on editor operations; pub-sub and hooks live in RichTextAdapter + EventEmitter.
 */
export interface RichTextEngineAdapter {
  get editor(): ProseMirrorEditor | TiptapEditor | SlateEditor | QuillEditorController | null
  get engine(): SupportedEngineType
  updateEditor?: (props: any) => void /** Such library like prosemirror handle view DOM and state in seperated lifecycle so need this */
  /** The underlying editor engine instance (e.g., Tiptap Editor, ProseMirror EditorState, etc.) */
  createTransaction(): RichTextTransaction
  isExtensionAvailable(extensionNames: string | string[]): boolean

  isEditable: () => boolean
  isFocus: () => boolean

  isNodeTypeSelected: (types: string[]) => boolean
  isNodeTypeActive: (name: string | null, attributes?: {}) => boolean
  isMarkActive: (name: string | null, attributes?: {}) => boolean
  isNodeTypeInSchema: (typeName: string) => boolean
  isMarkInSchema: (markName: string) => boolean

  findNodePosition: (node: any) => number | null

  getSelectionMarkTypeList: () => readonly any[]
  getMarkTypeInSchema: (markName: string) => any | undefined
  getSelectionAttributes: (typeOrName: string | any) => any
  getSelectionType: () => 'inline' | 'block' | 'unknown'
  getSelectionNodes: () => RichTextNodeWrapper

  isMarkSetable: (markName: string | any) => boolean
  isNodeSetable: (nodeName: string | any, attributes?: {}) => boolean

  getSelection: () => { from: number, to: number, isEmpty: boolean, $anchor?: any }
  getCursorCoord: () => EditorCursorCoord

  createNode(pos: number, atNode?: any): any

  undoable: () => boolean
  redoable: () => boolean
  undo: () => boolean
  redo: () => boolean

  // Content transfer API
  getHTML: () => any
  setContentFromHTML: (htmlContent: string) => void
  getInternalContent: () => any
  setInternalContent: (content: any) => void

  destroy: () => void
  isDestroyed: () => boolean
}

/**
 * Application-facing Facade over editor engines (Tiptap, ProseMirror, etc.)
 * and the EventEmitter Pub-Sub Broker for external hook/proxy integration.
 */
export class RichTextAdapter {
  private readonly bus: EventEmitter<RichTextEventMap>
  private readonly engineAdapter: RichTextEngineAdapter
  private readonly brokerUnsubscribers: Array<() => void> = []

  constructor(
    engineAdapter: RichTextEngineAdapter,
    eventBus: EventEmitter<RichTextEventMap> = new EventEmitter<RichTextEventMap>(),
  ) {
    this.engineAdapter = engineAdapter
    this.bus = eventBus
    this.bindProxyChannels()
  }

  /** Shared Pub-Sub Broker used to attach hooks and proxy modules without modifying adapter source. */
  get eventBus(): EventEmitter<RichTextEventMap> { return this.bus }
  get editor(): ProseMirrorEditor | TiptapEditor | SlateEditor | QuillEditorController | null { return this.engineAdapter.editor }
  get engine(): SupportedEngineType { return this.engineAdapter.engine }

  updateEditor(props: any): void {
    this.engineAdapter.updateEditor?.(props)
    this.bus.emit("engineUpdate", { props })
  }

  createTransaction(): RichTextTransaction {
    const tx = this.engineAdapter.createTransaction()
    const bus = this.bus
    const engineAdapter = this.engineAdapter

    // Wrap commit() so proxy hooks can observe or cancel facade transactions uniformly across engines.
    const txProxy: RichTextTransaction = new Proxy(tx, {
      get(target, prop) {
        if (prop === "commit") {
          return () => {
            const allowed = bus.emit("beforeTransaction", {
              editor: engineAdapter.editor,
              transaction: target,
            })
            if (!allowed) return false
            const committed = target.commit()
            bus.emit("afterTransaction", { transaction: target, committed })
            return committed
          }
        }
        const value = Reflect.get(target, prop, target)
        if (typeof value === "function") {
          return (...args: any[]) => {
            const result = value.apply(target, args)
            return result === target ? txProxy : result
          }
        }
        return value
      },
    })

    return txProxy
  }
  isExtensionAvailable(extensionNames: string | string[]): boolean { return this.engineAdapter.isExtensionAvailable(extensionNames) }

  isEditable(): boolean { return this.engineAdapter.isEditable() }
  isFocus(): boolean { return this.engineAdapter.isFocus() }

  isNodeTypeSelected(types: string[]): boolean { return this.engineAdapter.isNodeTypeSelected(types) }
  isNodeTypeActive(name: string | null, attributes?: {}): boolean { return this.engineAdapter.isNodeTypeActive(name, attributes) }
  isMarkActive(name: string | null, attributes?: {}): boolean { return this.engineAdapter.isMarkActive(name, attributes) }
  isNodeTypeInSchema(typeName: string): boolean { return this.engineAdapter.isNodeTypeInSchema(typeName) }
  isMarkInSchema(markName: string): boolean { return this.engineAdapter.isMarkInSchema(markName) }

  findNodePosition(node: any): number | null { return this.engineAdapter.findNodePosition(node) }

  getSelectionMarkTypeList(): readonly any[] { return this.engineAdapter.getSelectionMarkTypeList() }
  getMarkTypeInSchema(markName: string): any | undefined { return this.engineAdapter.getMarkTypeInSchema(markName) }
  getSelectionAttributes(typeOrName: string | any): any { return this.engineAdapter.getSelectionAttributes(typeOrName) }
  getSelectionType(): 'inline' | 'block' | 'unknown' { return this.engineAdapter.getSelectionType() }
  getSelectionNodes(): RichTextNodeWrapper { return this.engineAdapter.getSelectionNodes() }

  isMarkSetable(markName: string | any): boolean { return this.engineAdapter.isMarkSetable(markName) }
  isNodeSetable(nodeName: string | any, attributes?: {}): boolean { return this.engineAdapter.isNodeSetable(nodeName, attributes) }

  getSelection(): { from: number, to: number, isEmpty: boolean, $anchor?: any } { return this.engineAdapter.getSelection() }
  getCursorCoord(): EditorCursorCoord { return this.engineAdapter.getCursorCoord() }

  createNode(pos: number, atNode?: any): any { return this.engineAdapter.createNode(pos, atNode) }

  undoable(): boolean { return this.engineAdapter.undoable() }
  redoable(): boolean { return this.engineAdapter.redoable() }
  undo(): boolean { return this.engineAdapter.undo() }
  redo(): boolean { return this.engineAdapter.redo() }

  getHTML(): any { return this.engineAdapter.getHTML() }
  setContentFromHTML(htmlContent: string): void {
    this.engineAdapter.setContentFromHTML(htmlContent)
    this.bus.emit("contentChange", { type: "html", content: htmlContent })
  }
  getInternalContent(): any { return this.engineAdapter.getInternalContent() }
  setInternalContent(content: any): void {
    this.engineAdapter.setInternalContent(content)
    this.bus.emit("contentChange", { type: "internal", content })
  }

  // Event Bus / Pub-Sub Broker API (isolated from internal vendor event emitters)
  on<EventName extends StringKeyOf<RichTextEventMap>>(
    event: EventName,
    callback: CallbackFunction<RichTextEventMap, EventName>,
  ): () => void { return this.bus.on(event, callback) }
  once<EventName extends StringKeyOf<RichTextEventMap>>(
    event: EventName,
    callback: CallbackFunction<RichTextEventMap, EventName>,
  ): () => void { return this.bus.once(event, callback) }
  off<EventName extends StringKeyOf<RichTextEventMap>>(
    event: EventName,
    callback?: CallbackFunction<RichTextEventMap, EventName>,
  ): void {
    this.bus.off(event, callback)
  }
  emit<EventName extends StringKeyOf<RichTextEventMap>>(
    event: EventName,
    ...args: CallbackType<RichTextEventMap, EventName>
  ): boolean { return this.bus.emit(event, ...args) }
  addHook<EventName extends StringKeyOf<RichTextEventMap> | "*">(
    event: EventName,
    handler: EventHookHandler<RichTextEventMap, EventName>,
    phase: EventHookPhase = "before",
  ): () => void { return this.bus.addHook(event, handler, phase) }
  registerProxy(proxy: EventProxy<RichTextEventMap>): () => void { return this.bus.registerProxy(proxy) }

  destroy(): void {
    this.bus.emit("destroy")
    this.disposeBrokerBindings()
    this.engineAdapter.destroy()
  }
  isDestroyed(): boolean { return this.engineAdapter.isDestroyed() }

  private bindProxyChannels(): void {
    this.brokerUnsubscribers.push(
      this.bus.on("proxy:execute", (handler) => handler?.(this)),
      this.bus.on("proxy:setHTML", (htmlContent) => this.setContentFromHTML(htmlContent)),
      this.bus.on("proxy:setInternalContent", (content) => this.setInternalContent(content)),
      this.bus.on("proxy:undo", () => { this.undo() }),
      this.bus.on("proxy:redo", () => { this.redo() }),
    )
  }

  private disposeBrokerBindings(): void {
    while (this.brokerUnsubscribers.length > 0) {
      this.brokerUnsubscribers.pop()?.()
    }
  }
}

export const isValidPosition = (
  pos: number | null | undefined
): pos is number => {
  return typeof pos === "number" &&
    Number.isFinite(pos) &&
    pos >= 0
}

export const checkEditorMarkNodeActive = (editor: RichTextAdapter, name: string | null, attributes?: {}) => {
  const checkActive = editor.isMarkActive ?? editor.isNodeTypeActive
  if (!checkActive) return false
  return checkActive.call(editor, name, attributes)
}