import type { EditorCursorCoord } from "@/hooks/tiptap-legacy/use-cursor-visibility"
import { Editor as TiptapEditor } from "@tiptap/react"
import { EditorState as ProseMirrorEditor } from "prosemirror-state"
import type { RichTextTransaction } from "./richtext-transaction"
// import type { EditorEvents } from "./_tiptaps"
// import { EventEmitter } from "@/libs/event-emitter"

export interface RichTextNodeWrapper {
  getChildren: () => RichTextNodeWrapper[]
  getLength: () => number
}

export type SupportedEngineType = 'tiptap' | 'slate' | 'quill' | 'prosemirror'

export interface RichTextAdapter {
  get editor(): ProseMirrorEditor | TiptapEditor | null
  get engine(): SupportedEngineType
  updateEditor?: (props: any) => void // because the adapter wrapped both state & views, so it is necessary
  /** The underlying editor engine instance (e.g., Tiptap Editor, Slate instance, etc.) */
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
  // toggleSelectionWithMark: (markName: string | any, attributes?: {}) => boolean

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

  // // Event subscription API
  on: (event: string, callback: (...args: any[]) => void) => void
  off: (event: string, callback: (...args: any[]) => void) => void

  // DOM lifecycle API
  // doBeforeMount?: () => void
  // mount: (element: HTMLElement) => void
  // doAfterMount?: () => void

  // doBeforeUnmount?: () => void
  // unmount: () => void
  // doAfterUnmount?: () => void

  destroy: () => void
  isDestroyed: () => boolean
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
  return checkActive(name, attributes)
}