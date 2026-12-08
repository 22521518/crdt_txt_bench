import {
  benchmark,
  DATASET_PATH,
  parse_sequential_joseph,
} from "@workspace/_benchmark/index";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createEditor, Editor, Transforms, type BaseEditor, type Descendant, type Operation } from "slate";
import * as A from "@automerge/automerge";
import { Repo, DocHandle } from "@automerge/automerge-repo";

type CustomElement = { type: "paragraph"; children: CustomText[] };
type CustomText = { text: string };

declare module "slate" {
  interface CustomTypes {
    Editor: BaseEditor;
    Element: CustomElement;
    Text: CustomText;
  }
}

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, "MutationObserver", { value: dom.window.MutationObserver, configurable: true });

const repo = new Repo({ network: [] });
function makeHandle(contents: { text: string }): DocHandle<{ text: string }> {
  const handle = repo.create<{ text: string }>();
  handle.change((d: { text: string }) => { d.text = contents.text; });
  return handle;
}

function withAutomerge(editor: Editor, handle: DocHandle<{ text: string }>): Editor {
  const { apply } = editor;
  editor.apply = (op: Operation) => {
    if (op.type === "insert_text") {
      handle.change((d: { text: string }) => {
        A.splice(d, ["text"], op.offset, 0, op.text);
      });
    } else if (op.type === "remove_text") {
      handle.change((d: { text: string }) => {
        A.splice(d, ["text"], op.offset, op.text.length, "");
      });
    }
    apply(op);
  };
  return editor;
}

let glob_count = 0;
function run_bench(dataset_path: string | URL) {
  const { startContent, endContent, txns } = parse_sequential_joseph(dataset_path);
  console.log("Start running automerge-slate", typeof dataset_path === 'string' ? dataset_path : dataset_path.pathname, " ", glob_count++);

  const handle = makeHandle({ text: startContent });
  const editor = withAutomerge(createEditor(), handle);
  editor.children = [
    {
      type: "paragraph",
      children: [{ text: startContent }],
    },
  ] as Descendant[];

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

    const finalContent = Editor.string(editor, []);
    assert.equal(finalContent, endContent, `[${NAME_FILE}] Slate editor text differs from expected endContent`);
    assert.equal(handle.doc().text, endContent, `[${NAME_FILE}] Automerge handle.doc().text differs from expected endContent`);
    return finalContent;
  } catch (err) {
    console.error(`${NAME_FILE} document mismatch:`, err);
  }
}

const argv_start = process.argv.length > 2 ? process.argv[2] : '--start=0';
const argv_end = process.argv.length > 3 ? process.argv[3] : '--end=-1';
const argv_warmup = process.argv.length > 4 ? process.argv[4] : '--warmup=1';
const argv_iterations = process.argv.length > 5 ? process.argv[5] : '--iteration=1';

const start = Number(argv_start.split('=')[1]);
const end = Number(argv_end.split('=')[1]) > 0 ? Number(argv_end.split('=')[1]) : undefined;
const warmup = Math.max(Number(argv_warmup.split('=')[1]), 0);
const iterations = Math.max(Number(argv_iterations.split('=')[1]), 1);

const NAME_FILE = 'automerge_slate';
DATASET_PATH.slice(start, end).forEach(async data => {
  console.log(data.pathname);
  const result = await benchmark(run_bench, data, { warmup: warmup, iterations: iterations, collectMemory: true }, NAME_FILE);
  console.log("Automerge-Slate benchmark:\n", "\n", JSON.stringify(result));
});
