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
import { Editable, Slate, type ReactEditor } from "slate-react"

import type { RichTextAdapter } from "@/adapters/richtext-adapter"
import { createSlateEditableBridge } from "@/adapters/slate/slate-editor-factory"
import type { SlateTiptapEditor } from "@/adapters/slate/_tiptaps"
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
    setEditorState((prevState) => {
      if (!prevState) return prevState
      if (!tr.before.eq(prevState.doc)) {
        if (!tr.docChanged) return prevState
        try {
          const rebasedTr = prevState.tr
          for (const step of tr.steps) {
            rebasedTr.step(step)
          }
          return prevState.apply(rebasedTr)
        } catch {
          return prevState
        }
      }
      return prevState.apply(tr)
    })
  }, [])

  if (!editorState) return null

  return (
    <div role="presentation" className="richtxt-editor-content">
      <ProseMirror
        key={getInstanceKey(editor, "pm")}
        state={editorState}
        dispatchTransaction={dispatchTransaction}
      >
        <ProseMirrorBridge editor={editor} />
        <ProseMirrorDoc
          className="tiptap ProseMirror richtxt-editor"
          autoCapitalize="off"
          autoCorrect="off"
          aria-label="Main content area, start typing to enter text."
        />
      </ProseMirror>
    </div>
  )
}

const editorInstanceIds = new WeakMap<object, number>()
let nextInstanceId = 1

function getInstanceKey(instance: object, prefix: string): string {
  let id = editorInstanceIds.get(instance)
  if (!id) {
    id = nextInstanceId++
    editorInstanceIds.set(instance, id)
  }
  return `${prefix}-${id}`
}

function SlateContent({ editor }: { editor: RichTextAdapter }) {
  const slateEditor = editor.editor as SlateTiptapEditor | null
  const bridge = React.useMemo(
    () => (slateEditor ? createSlateEditableBridge(editor, slateEditor) : null),
    [editor, slateEditor],
  )

  React.useEffect(() => {
    if (!slateEditor) return
    editor.emit("mount", { editor: slateEditor })
    return () => {
      editor.emit("unmount", { editor: slateEditor })
    }
  }, [editor, slateEditor])

  if (!slateEditor || !bridge) return null

  return (
    <div role="presentation" className="richtxt-editor-content">
      <Slate
        key={getInstanceKey(slateEditor, "slate")}
        editor={slateEditor as unknown as ReactEditor}
        initialValue={bridge.initialValue}
        onChange={bridge.onChange}
      >
        <Editable
          className="tiptap ProseMirror richtxt-editor"
          readOnly={!editor.isEditable()}
          renderElement={bridge.renderElement}
          renderLeaf={bridge.renderLeaf}
          onKeyDown={bridge.onKeyDown}
          onFocus={bridge.onFocus}
          onBlur={bridge.onBlur}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Main content area, start typing to enter text."
        />
      </Slate>
    </div>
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
      {editor.engine === "slate" && <SlateContent editor={editor} />}
    </>
  )
}
