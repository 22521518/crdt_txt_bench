import {
  benchmark,
  DATASET_PATH,
  parse_sequential_joseph,
} from "@workspace/_benchmark/index";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import * as Y from "@y/y";
import {
  syncPlugin,
  configureYProsemirror,
  pmnodeToDelta,
} from "@y/prosemirror";

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, "MutationObserver", { value: dom.window.MutationObserver, configurable: true });
Object.defineProperty(globalThis, "Node", { value: dom.window.Node, configurable: true });
Object.defineProperty(globalThis, "Element", { value: dom.window.Element, configurable: true });
Object.defineProperty(globalThis, "HTMLElement", { value: dom.window.HTMLElement, configurable: true });
Object.defineProperty(globalThis, "Text", { value: dom.window.Text, configurable: true });
Object.defineProperty(globalThis, "CustomEvent", { value: dom.window.CustomEvent, configurable: true });
Object.defineProperty(globalThis, "DOMParser", { value: dom.window.DOMParser, configurable: true });

const { Editor, Extension } = await import("@tiptap/core");
const { default: StarterKit } = await import("@tiptap/starter-kit");

const YjsSyncExtension = Extension.create({
  name: "yjsSync",
  addProseMirrorPlugins() {
    return [syncPlugin()];
  },
});

let glob_count = 0;
function run_bench(dataset_path: string | URL) {
  const { startContent, endContent, txns } = parse_sequential_joseph(dataset_path);
  console.log("Start running y-tiptap", typeof dataset_path === 'string' ? dataset_path : dataset_path.pathname, " ", glob_count++);

  const ydoc = new Y.Doc();
  const ytype = ydoc.get("prosemirror");

  const mount = document.createElement("div");
  document.body.appendChild(mount);

  const editor = new Editor({
    element: mount,
    extensions: [StarterKit, YjsSyncExtension],
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: startContent.length > 0 ? [{ type: "text", text: startContent }] : [],
        },
      ],
    },
  });

  const view = editor.view;
  ytype.applyDelta(pmnodeToDelta(view.state.doc));

  try {
    configureYProsemirror({ ytype })(view.state, view.dispatch);

    let i = -1;
    for (const { patches } of txns) {
      assert(patches != null && patches.length > 0);
      if (i % 10000 == 0) console.log(i);
      i++;
      for (const [pos, delHere, insContent] of patches) {
        const from = pos + 1;
        const to = from + delHere;
        let tr = view.state.tr;

        if (delHere > 0) tr = tr.delete(from, to);
        if (insContent.length > 0) tr = tr.insertText(insContent, from);

        view.dispatch(tr);
      }
    }

    const finalContent = view.state.doc.textContent;
    assert.equal(finalContent, endContent, `[${NAME_FILE}] Tiptap editor textContent differs from expected endContent`);
    assert.equal(ytype.toString(), endContent, `[${NAME_FILE}] Yjs ytype text differs from expected endContent`);
    return finalContent;
  } catch (err) {
    console.error(`${NAME_FILE} document mismatch:`, err);
  } finally {
    editor.destroy();
    ydoc.destroy();
    mount.remove();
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

const NAME_FILE = 'yjs_tiptap';
DATASET_PATH.slice(start, end).forEach(async data => {
  console.log(data.pathname);
  const result = await benchmark(run_bench, data, { warmup: warmup, iterations: iterations, collectMemory: true }, NAME_FILE);
  console.log("Yjs v2 + Tiptap benchmark:\n", "\n", JSON.stringify(result));
});
