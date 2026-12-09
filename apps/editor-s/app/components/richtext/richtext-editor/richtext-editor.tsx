import React from 'react'
// --- Styles ---
import "./richtext-editor.scss"
import "@/components/tiptap-nodes/blockquote-node/blockquote-node.scss"
import "@/components/tiptap-nodes/code-block-node/code-block-node.scss"
import "@/components/tiptap-nodes/list-node/list-node.scss"
import "@/components/tiptap-nodes/heading-node/heading-node.scss"
import "@/components/tiptap-nodes/paragraph-node/paragraph-node.scss"

import { useIsMobile } from '@/hooks/tiptap-legacy/use-mobile'
import { useWindowSize } from '@/hooks/tiptap-legacy/use-window-size'
import { RichTextProvider } from '@/contexts/richtext-context'
import { useCursorVisibility } from '@/hooks/tiptap-legacy/use-cursor-visibility'
import { Toolbar, MainToolbarContent, MobileToolbarContent } from '@/components/richtext/toolbar'
import { EditorContent } from './richtext-editor-content' 
import { useRichTextContext } from '@/hooks/richtext-singleton'
import { createTiptapEditorAdapter, tiptapEditorFactory } from '@/adapters/tiptaps/tiptap-editor-factory'
import { createProsemirrorEditor } from '@/adapters/prosemirror/prosemirror-editor-factory'
import { createSlateEditor } from '@/adapters/slate/slate-editor-factory'
import { createQuillEditor } from '@/adapters/quill/quill-editor-factory'

import defauContent from '@/adapters/tiptaps/data/content.json'

export function RichTextEditor() {
  const isMobile = useIsMobile()
  const { height } = useWindowSize()
  const [mobileView, setMobileView] = React.useState<"main" | "highlighter" | "link">("main")
  const toolbarRef = React.useRef<HTMLDivElement>(null)
  const { editor, switchEditor } = useRichTextContext()

  const rect = useCursorVisibility({
    cursorCoord: editor ? editor.getCursorCoord() : null,
    isFocus: editor ? editor.isFocus() : false,
    overlayHeight: toolbarRef.current?.getBoundingClientRect().height ?? 0,
  })

  const hasInitializedRef = React.useRef(false)
  React.useEffect(() => {
    if (hasInitializedRef.current || !editor) return
    const DEFAULT_HTML_CONTENT = tiptapEditorFactory.createEditor({ initialContent: defauContent }).adapter.getHTML()

    hasInitializedRef.current = true
    editor.setContentFromHTML(DEFAULT_HTML_CONTENT)
  }, [editor])


  React.useEffect(() => {
    if (!isMobile && mobileView !== "main") {
      setMobileView("main")
    }
  }, [isMobile, mobileView])
  
  return (
    <div className="richtxt-editor-wrapper">
      <div style={{ display: "flex", gap: "8px", padding: "8px 16px" }}>
        <button
          type="button"
          onClick={() => switchEditor(createTiptapEditorAdapter().adapter, { transferContent: true, destroyOld: true })}
          style={editor?.engine==='tiptap'? { border: "2px solid red" }: {border: "1px solid black"}}
        >
          Tiptap
        </button>
        <button
          type="button"
          onClick={() => switchEditor(createProsemirrorEditor().adapter, { transferContent: true, destroyOld: true })}
          style={editor?.engine==='prosemirror'? { border: "2px solid red" }: {border: "1px solid black"}}
        >
          ProseMirror
        </button>
        <button
          type="button"
          onClick={() => switchEditor(createSlateEditor().adapter, { transferContent: true, destroyOld: true })}
          style={editor?.engine==='slate'? { border: "2px solid red" }: {border: "1px solid black"}}
        >
          Slate
        </button>
        <button
          type="button"
          onClick={() => switchEditor(createQuillEditor().adapter, { transferContent: true, destroyOld: true })}
          style={editor?.engine==='quill'? { border: "2px solid red" }: {border: "1px solid black"}}
        >
          Quill
        </button>
      </div>

      <RichTextProvider>
        <Toolbar
          ref={toolbarRef}
          style={{ ...(isMobile ? { bottom: `calc(100% - ${height - rect.y}px)` } : {}) }}
        >
          {mobileView === "main" ? 
          (<MainToolbarContent onHighlighterClick={() => setMobileView("highlighter")} onLinkClick={() => setMobileView("link")} isMobile={isMobile} />) 
          : 
          (<MobileToolbarContent type={mobileView === "highlighter" ? "highlighter" : "link"} onBack={() => setMobileView("main")} />)}
        </Toolbar>

        <EditorContent/>
      </RichTextProvider>
    </div>
  )
}
