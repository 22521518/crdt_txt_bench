import type { RichTextAdapter, RichTextEventMap } from "./richtext-adapter"
import type { EventEmitter } from "@/libs/event-emitter"

export interface EditorFactoryOptions {
  initialContent?: any
  eventBus?: EventEmitter<RichTextEventMap>
  [key: string]: any
}

/**
 * Abstract factory interface for creating RichTextWrapper instances.
 * Concrete editor engines (Tiptap, Quill, Slate, etc.) implement this interface.
 */
export interface RichTextEditorFactory<
  TOptions extends EditorFactoryOptions = EditorFactoryOptions,
  TWrapper extends RichTextAdapter = RichTextAdapter
> {
  readonly name: string
  createEditor(options?: TOptions): { adapter: TWrapper, editor: any }
}
