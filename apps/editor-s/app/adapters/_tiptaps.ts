import Highlight from "@tiptap/extension-highlight";
import { TaskList, TaskItem } from "@tiptap/extension-list";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import TextAlign from "@tiptap/extension-text-align";
import Typography from "@tiptap/extension-typography";
import { Selection } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import { Editor, type Extension, type Extensions, type Node as TiptapNode, type Mark as TiptapMark } from "@tiptap/core";
import { callOrReturn, getExtensionField, type NodeConfig } from "@tiptap/core";

export { type Extensions, callOrReturn, getExtensionField, type NodeConfig }

// import { getSchemaSpecByResolvedExtensions } from "@tiptap/react";
// import { Schema } from "@tiptap/pm/model";
// import { JSDOM } from "jsdom";
// const dom = new JSDOM("<!doctype html><html><body></body></html>");
// Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
// Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
// Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
// Object.defineProperty(globalThis, "MutationObserver", { value: dom.window.MutationObserver, configurable: true });
// const spec = getProsemirrorSchemaFromTiptapExtension().nodes["taskItem"].schema.spec
// console.log(JSON.stringify(spec))
// const markNodeFromExtensions = getSchemaSpecByResolvedExtensions(getDefaultExtensions())
// console.log(JSON.stringify(markNodeFromExtensions))

export function getDefaultExtensions(): Extensions {
  return [
    StarterKit.configure({
      horizontalRule: false,
      link: {
        openOnClick: false,
        enableClickSelection: true,
      },
    }),
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Selection,
    Typography,
    Highlight.configure({ multicolor: true }),
    Superscript,
    Subscript,
  ]
}

export function splitExtensions(extensions: Extensions = getDefaultExtensions()) {
  const baseExtensions = extensions.filter(extension => extension.type === 'extension',) as Extension[]
  const nodeExtensions = extensions.filter(extension => extension.type === 'node') as TiptapNode[]
  const markExtensions = extensions.filter(extension => extension.type === 'mark') as TiptapMark[]

  return {
    baseExtensions,
    nodeExtensions,
    markExtensions,
  }
}

export function getSplittableMarks(extension: Extensions = getDefaultExtensions()) {
  const { markExtensions } = splitExtensions(extension)
  return markExtensions.filter(ext => callOrReturn(getExtensionField(ext, 'keepOnSplit', {})))
}


export function getProsemirrorPropsFromTiptapLegacy(disableCollaboration: boolean = false) {
  // TODO: maybe need the tiptap core extension
  const defaulExt = getDefaultExtensions()
  const extensions = disableCollaboration ? defaulExt.filter(extension => extension.name !== 'collaboration') : defaulExt
  const editor = new Editor({ extensions });
  return {
    schema: editor.schema,
    plugins: editor.state.plugins
  }
}

// import type { Mark, Slice } from "prosemirror-model";
// import { EditorState, Transaction } from "prosemirror-state";
// import type { Transform } from "prosemirror-transform";
//
// export interface EditorEvents {
//   mount: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//   }
//   unmount: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//   }
//   beforeCreate: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//   }
//   create: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//   }
//   contentError: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The error that occurred while parsing the content
//      */
//     error: Error
//     /**
//      * If called, will re-initialize the editor with the collaboration extension removed.
//      * This will prevent syncing back deletions of content not present in the current schema.
//      */
//     disableCollaboration: () => void
//   }
//   update: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The transaction that caused the update
//      */
//     transaction: Transaction
//     /**
//      * Appended transactions that were added to the initial transaction by plugins
//      */
//     appendedTransactions: Transaction[]
//   }
//   selectionUpdate: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The transaction that caused the selection update
//      */
//     transaction: Transaction
//   }
//   beforeTransaction: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The transaction that will be applied
//      */
//     transaction: Transaction
//     /**
//      * The next state of the editor after the transaction is applied
//      */
//     nextState: EditorState
//   }
//   transaction: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The initial transaction
//      */
//     transaction: Transaction
//     /**
//      * Appended transactions that were added to the initial transaction by plugins
//      */
//     appendedTransactions: Transaction[]
//   }
//   focus: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The focus event
//      */
//     event: FocusEvent
//     /**
//      * The transaction that caused the focus
//      */
//     transaction: Transaction
//   }
//   blur: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The focus event
//      */
//     event: FocusEvent
//     /**
//      * The transaction that caused the blur
//      */
//     transaction: Transaction
//   }
//   destroy: void
//   paste: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The clipboard event
//      */
//     event: ClipboardEvent
//     /**
//      * The slice that was pasted
//      */
//     slice: Slice
//   }
//   drop: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The drag event
//      */
//     event: DragEvent
//     /**
//      * The slice that was dropped
//      */
//     slice: Slice
//     /**
//      * Whether the content was moved (true) or copied (false)
//      */
//     moved: boolean
//   }
//   delete: {
//     /**
//      * The editor instance
//      */
//     editor: Editor
//     /**
//      * The range of the deleted content (before the deletion)
//      */
//     deletedRange: Range
//     /**
//      * The new range of positions of where the deleted content was in the new document (after the deletion)
//      */
//     newRange: Range
//     /**
//      * The transaction that caused the deletion
//      */
//     transaction: Transaction
//     /**
//      * The combined transform (including all appended transactions) that caused the deletion
//      */
//     combinedTransform: Transform
//     /**
//      * Whether the deletion was partial (only a part of this content was deleted)
//      */
//     partial: boolean
//     /**
//      * This is the start position of the mark in the document (before the deletion)
//      */
//     from: number
//     /**
//      * This is the end position of the mark in the document (before the deletion)
//      */
//     to: number
//   } & (
//     | {
//       /**
//        * The content that was deleted
//        */
//       type: 'node'
//       /**
//        * The node which the deletion occurred in
//        * @note This can be a parent node of the deleted content
//        */
//       node: Node
//       /**
//        * The new start position of the node in the document (after the deletion)
//        */
//       newFrom: number
//       /**
//        * The new end position of the node in the document (after the deletion)
//        */
//       newTo: number
//     }
//     | {
//       /**
//        * The content that was deleted
//        */
//       type: 'mark'
//       /**
//        * The mark that was deleted
//        */
//       mark: Mark
//     }
//   )
// }