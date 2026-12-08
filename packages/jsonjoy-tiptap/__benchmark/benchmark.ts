import {
  benchmark,
  DATASET_PATH,
  parse_sequential_joseph,
} from "@workspace/_benchmark/index";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { ModelWithExt, ext } from 'json-joy/lib/json-crdt-extensions';
import { FromPm, ProseMirrorFacade } from '@jsonjoy.com/collaborative-prosemirror';
import { PeritextBinding } from '@jsonjoy.com/collaborative-peritext';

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

const { Editor } = await import("@tiptap/core");
const { default: StarterKit } = await import("@tiptap/starter-kit");

let glob_count = 0;
function run_bench(dataset_path: string | URL) {
  const { startContent, endContent, txns } = parse_sequential_joseph(dataset_path);
  console.log("Start running jsonjoy-tiptap", typeof dataset_path === 'string' ? dataset_path : dataset_path.pathname, " ", glob_count++);

  const mount = document.createElement("div");
  document.body.appendChild(mount);

  const editor = new Editor({
    element: mount,
    extensions: [StarterKit],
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

  // Create new Peritext model for each iteration.
  const model = ModelWithExt.create(ext.peritext.new(""));
  const txt = model.s.toExt().peritext();

  // Convert initial Tiptap/ProseMirror document into Peritext.
  const viewRange = FromPm.convert(view.state.doc);
  txt.editor.merge(viewRange);
  txt.refresh();
  const peritextRef = () => model.s.toExt();

  const facade = new ProseMirrorFacade(view, peritextRef);
  const unbind = PeritextBinding.bind(peritextRef, facade);

  try {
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
    const actual = model.view();
    if (!Array.isArray(actual)) {
      assert.equal(actual, '\n' + endContent, `[${NAME_FILE}] JsonJoy Peritext model.view() string differs from expected "\\n" + endContent`);
    } else {
      const actualText = actual.map((op: { insert: string }) => op.insert).join('');
      assert.equal(actualText, endContent, `[${NAME_FILE}] JsonJoy Peritext model.view() delta text differs from expected endContent`);
    }

    return finalContent;
  } catch (err) {
    console.error(`${NAME_FILE} document mismatch:`, err);
  } finally {
    unbind();
    model.api.stopAutoFlush?.();
    facade.dispose();
    editor.destroy();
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

const NAME_FILE = 'jsonjoy_tiptap';
DATASET_PATH.slice(start, end).forEach(async data => {
  console.log(data.pathname);
  const result = await benchmark(run_bench, data, { warmup: warmup, iterations: iterations, collectMemory: true }, NAME_FILE);
  console.log("JsonJoy + Peritext + Tiptap benchmark:\n", "\n", JSON.stringify(result));
});
