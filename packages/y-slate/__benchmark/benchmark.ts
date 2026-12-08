import {
  benchmark,
  DATASET_PATH,
  parse_sequential_joseph,
} from "@workspace/_benchmark/index";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createEditor, Descendant, Editor, Node, Transforms, type BaseEditor } from "slate";
import * as Y from "yjs";
import {
  withYjs,
  YjsEditor,
  slateNodesToInsertDelta,
  yTextToSlateElement,
} from "@slate-yjs/core";
import { mkdir, writeFile } from "node:fs/promises";

type CustomElement = { type: "paragraph"; children: CustomText[] };
type CustomText = { text: string };

declare module "slate" {
  interface CustomTypes {
    Editor: BaseEditor & YjsEditor;
    Element: CustomElement;
    Text: CustomText;
  }
}

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, "MutationObserver", { value: dom.window.MutationObserver, configurable: true });

let glob_count = 0;
async function run_bench(dataset_path: string | URL) {
  const { startContent, endContent, txns } = parse_sequential_joseph(dataset_path);
  console.log("Start running y-slate", typeof dataset_path === 'string' ? dataset_path : dataset_path.pathname, " ", glob_count++);

  const ydoc = new Y.Doc();
  const sharedType = ydoc.get("slate", Y.XmlText);
  sharedType.applyDelta(
    slateNodesToInsertDelta([
      {
        type: "paragraph",
        children: [{ text: startContent }],
      },
    ])
  );

  const editor = withYjs(createEditor(), sharedType);
  YjsEditor.connect(editor);

  try {
    let i = -1;
    for (const { patches } of txns) {
      assert(patches != null && patches.length > 0);
      if (i % 10000 == 0) console.log(i);
      i++;
      for (const [pos, delHere, insContent] of patches) {
        if (delHere > 0) {
          Transforms.delete(editor, {
            at: {
              anchor: { path: [0, 0], offset: pos },
              focus: { path: [0, 0], offset: pos + delHere },
            },
          });
        }
        if (insContent.length > 0) {
          Transforms.insertText(editor, insContent, {
            at: { path: [0, 0], offset: pos },
          });
        }
      }
    }

    let finalContent = Node.string(editor);
    const serialize = (nodes: Node[]) => nodes.map(n => Node.string(n)).join('\n')

    finalContent = serialize(editor.children)
    // await mkdir("D:\\Code\\vsc_tsjs_profile\\crdt_txt_bench\\duumy", { recursive: true });
    // await writeFile("D:\\Code\\vsc_tsjs_profile\\crdt_txt_bench\\duumy\\out.json", JSON.stringify(editor, null, 2), "utf-8");

    assert.equal(finalContent, endContent, `[${NAME_FILE}] Slate editor text differs from expected endContent`);
    assert.equal(Node.string(yTextToSlateElement(sharedType)), endContent, `[${NAME_FILE}] Yjs sharedType text differs from expected endContent`);
    return finalContent;
  } catch (err) {
    console.error(`${NAME_FILE} document mismatch:`, err);
  } finally {
    YjsEditor.disconnect(editor);
    ydoc.destroy();
  }
}

// function getSlateContent(editorOrNode: Editor | Descendant) {
//   if (editorOrNode.children.length === 0)
// }

const argv_start = process.argv.length > 2 ? process.argv[2] : '--start=0';
const argv_end = process.argv.length > 3 ? process.argv[3] : '--end=-1';
const argv_warmup = process.argv.length > 4 ? process.argv[4] : '--warmup=1';
const argv_iterations = process.argv.length > 5 ? process.argv[5] : '--iteration=1';

const start = Number(argv_start.split('=')[1]);
const end = Number(argv_end.split('=')[1]) > 0 ? Number(argv_end.split('=')[1]) : undefined;
const warmup = Math.max(Number(argv_warmup.split('=')[1]), 0);
const iterations = Math.max(Number(argv_iterations.split('=')[1]), 1);

const NAME_FILE = 'y_slate';
DATASET_PATH.slice(start, end).forEach(async data => {
  console.log(data.pathname);
  const result = await benchmark(run_bench, data, { warmup: warmup, iterations: iterations, collectMemory: true }, NAME_FILE);
  console.log("Yjs + Slate benchmark:\n", "\n", JSON.stringify(result));
});
