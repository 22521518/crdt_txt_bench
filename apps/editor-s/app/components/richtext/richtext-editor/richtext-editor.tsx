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
// import { createTiptapEditorAdapter } from '@/adapters/tiptaps/tiptap-editor-factory'
import { createProsemirrorEditor } from '@/adapters/prosemirror/prosemirror-editor-factory'
import { createSlateEditor } from '@/adapters/slate/slate-editor-factory'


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
        >
          Tiptap
        </button>
        <button
          type="button"
          onClick={() => switchEditor(createProsemirrorEditor().adapter, { transferContent: true, destroyOld: true })}
        >
          ProseMirror
        </button>
        <button
          type="button"
          onClick={() => switchEditor(createSlateEditor().adapter, { transferContent: true, destroyOld: true })}
        >
          Slate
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
