import React from "react"
import type { EditorState, Transaction } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { Editor as TipTapEditor, EditorContent as TiptapView } from "@tiptap/react"
import {
  ProseMirror,
  ProseMirrorDoc,
  useEditorEffect,
  useEditorEventListener,
} from "@handlewithcare/react-prosemirror"

import type { RichTextAdapter } from "@/adapters/richtext-adapter"
import { useRichTextContext } from "@/hooks/richtext-singleton"

function ProseMirrorBridge({ editor }: { editor: RichTextAdapter }) {
  const lastAdapterRef = React.useRef<RichTextAdapter | null>(null)
  const lastViewRef = React.useRef<EditorView | null>(null)
  const lastStateRef = React.useRef<EditorState | null>(null)

  useEditorEffect((view) => {
    const prevAdapter = lastAdapterRef.current
    const prevView = lastViewRef.current
    const prevState = lastStateRef.current

    if (prevAdapter === editor && prevView === view && prevState === view.state) return

    const docChanged =
      prevAdapter === editor && prevState !== null && prevState.doc !== view.state.doc
    lastAdapterRef.current = editor
    lastViewRef.current = view
    lastStateRef.current = view.state

    editor.updateEditor(view)
    if (docChanged) {
      editor.emit("update", { editor: view.state })
    }
  })

  useEditorEffect((view) => {
    editor.emit("mount", { editor: view.state })
    return () => {
      editor.emit("unmount", { editor: view.state })
    }
  }, [editor])

  useEditorEventListener("focus", (view, event) => {
    editor.emit("focus", { editor: view.state, event })
  })

  useEditorEventListener("blur", (view, event) => {
    editor.emit("blur", { editor: view.state, event })
  })

  return null
}

function ProseMirrorContent({ editor }: { editor: RichTextAdapter }) {
  const [trackedAdapter, setTrackedAdapter] = React.useState(editor)
  const [editorState, setEditorState] = React.useState<EditorState | null>(
    () => (editor.editor as EditorState | null) ?? null,
  )

  if (trackedAdapter !== editor) {
    setTrackedAdapter(editor)
    setEditorState((editor.editor as EditorState | null) ?? null)
  }

  const dispatchTransaction = React.useCallback((tr: Transaction) => {
    setEditorState((prevState) => (prevState ? prevState.apply(tr) : prevState))
  }, [])

  if (!editorState) return null

  return (
    <ProseMirror state={editorState} dispatchTransaction={dispatchTransaction}>
      <ProseMirrorBridge editor={editor} />
      <ProseMirrorDoc role="presentation" className="richtxt-editor-content" />
    </ProseMirror>
  )
}

export function EditorContent() {
  const { editor } = useRichTextContext()

  if (!editor) return <>Something wrong!</>
  return (
    <>
      {editor.engine === "tiptap" && (
        <TiptapView
          editor={editor.editor as TipTapEditor}
          role="presentation"
          className="richtxt-editor-content"
        />
      )}
      {editor.engine === "prosemirror" && <ProseMirrorContent editor={editor} />}
    </>
  )
}
