import { useEditorEffect } from "@handlewithcare/react-prosemirror";
import type { EditorView } from "prosemirror-view";

export default function ProsesMirrorInternalBridge({ onStateChange }: { onStateChange: (view: any) => void }) {
  useEditorEffect((view: EditorView) => { onStateChange(view); }); 
  return null;
}