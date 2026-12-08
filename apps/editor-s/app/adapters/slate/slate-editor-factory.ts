import { EventEmitter } from "@/libs/event-emitter"
import { RichTextAdapter, type RichTextEngineAdapter, type RichTextEventMap, type RichTextNodeWrapper, type SupportedEngineType } from "../richtext-adapter"
import type { EditorCursorCoord } from "@/hooks/tiptap-legacy/use-cursor-visibility"
import type { RichTextTransaction } from "../richtext-transaction"

export const createSlateEditor = () => {

}

class SlateAdapter implements RichTextEngineAdapter {
  private internalEditor: any

  private supportedExtensions: string[]
  get engine(): SupportedEngineType { return 'slate' }
  get editor() { return this.internalEditorState }

  constructor(
    private internalEditorState: any, // initialize with the state constructor, but this will change during editing based on view manipulation
    private readonly eventBus?: EventEmitter<RichTextEventMap>,
  ) {
    this.supportedExtensions = ["textAlign"]
  }
  updateEditor?: ((props: any) => void) | undefined
  createTransaction(): RichTextTransaction {
    throw new Error("Method not implemented.")
  }
  isExtensionAvailable(extensionNames: string | string[]): boolean {
    throw new Error("Method not implemented.")
  }
  isEditable() { throw new Error("Method not implemented"); return false }
  isFocus() { throw new Error("Method not implemented"); return false }

  isNodeTypeSelected(types: string[]) { throw new Error("Method not implemented"); return false }
  isNodeTypeActive(name: string | null, attributes?: {}) { throw new Error("Method not implemented"); return false }
  isMarkActive(name: string | null, attributes?: {}) { throw new Error("Method not implemented"); return false }
  isNodeTypeInSchema(typeName: string) { throw new Error("Method not implemented"); return false }
  isMarkInSchema(markName: string) { throw new Error("Method not implemented"); return false }

  findNodePosition(node: any) { throw new Error("Method not implemented"); return null }

  getSelectionMarkTypeList() { throw new Error("Method not implemented"); return [] }
  getMarkTypeInSchema(markName: string) { throw new Error("Method not implemented") }
  getSelectionAttributes(typeOrName: string | any) { throw new Error("Method not implemented") }
  getSelectionType() { throw new Error("Method not implemented"); return 'unknown' as const }
  getSelectionNodes() { throw new Error("Method not implemented"); return { getChildren: () => [], getLength: () => 0 } }

  isMarkSetable(markName: string | any) { throw new Error("Method not implemented"); return false }
  isNodeSetable(nodeName: string | any, attributes?: {}) { throw new Error("Method not implemented"); return false }

  getSelection() { throw new Error("Method not implemented"); return { from: 0, to: 0, isEmpty: true } }
  getCursorCoord() { throw new Error("Method not implemented"); return { left: 0, right: 0, top: 0, bottom: 0 } }
  createNode(pos: number, atNode?: any) {
    throw new Error("Method not implemented.")
  }
  undoable() { throw new Error("Method not implemented"); return false }
  redoable() { throw new Error("Method not implemented"); return false }
  undo() { throw new Error("Method not implemented"); return false }
  redo() { throw new Error("Method not implemented"); return false }

  getHTML() { throw new Error("Method not implemented") }
  setContentFromHTML(htmlContent: string) { throw new Error("Method not implemented") }
  getInternalContent() { throw new Error("Method not implemented") }
  setInternalContent(content: any) { throw new Error("Method not implemented") }
  destroy() { throw new Error("Method not implemented") }
  isDestroyed() { throw new Error("Method not implemented"); return false }

}

const createRichTextWrapper = (
  editorState: any,
  eventBus: EventEmitter<RichTextEventMap> = new EventEmitter<RichTextEventMap>(),
): RichTextAdapter => {
  return new RichTextAdapter(new SlateAdapter(editorState, eventBus), eventBus)
}