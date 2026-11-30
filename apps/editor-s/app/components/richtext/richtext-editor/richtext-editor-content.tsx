import { useRichTextContext } from '@/hooks/richtext-singleton'
import { Editor as TipTapEditor, EditorContent as TiptapView } from "@tiptap/react"
import { ProseMirror, ProseMirrorDoc, } from "@handlewithcare/react-prosemirror";


export function EditorContent() {
  const { editor } = useRichTextContext()
  
  if (!editor) return <>Something wrong!</>
  return (<>
    { editor.engine === 'tiptap' && <TiptapView editor={editor.editor as TipTapEditor } role="presentation" className="richtxt-editor-content"/> }
    { editor.engine === 'prosemirror' && <ProseMirror><ProseMirrorDoc role="presentation" className="richtxt-editor-content"/></ProseMirror> }
  </>)
}
