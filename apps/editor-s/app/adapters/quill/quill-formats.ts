import type { TextAlign } from "../richtext-transaction";

// ---------------------------------------------------------------------------
// Minimal SSR-safe Structural Types for Quill v2
// ---------------------------------------------------------------------------

export interface QuillDeltaOp {
  insert?: string | Record<string, any>;
  delete?: number;
  retain?: number;
  attributes?: Record<string, any>;
}

export interface QuillDeltaLike {
  ops: QuillDeltaOp[];
}

export interface QuillRangeLike {
  index: number;
  length: number;
}

export interface QuillBoundsLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface QuillInstanceLike {
  root: HTMLElement;
  scroll: any;
  clipboard: {
    convert: (input: { html?: string; text?: string }) => QuillDeltaLike;
    dangerouslyPasteHTML: (index: number | string, html?: string, source?: string) => void;
    addMatcher: (
      selector: string | number,
      matcher: (node: Node, delta: QuillDeltaLike) => QuillDeltaLike,
    ) => void;
  };
  history: {
    stack: { undo: any[]; redo: any[] };
    undo: () => void;
    redo: () => void;
    clear: () => void;
  };
  getContents: (index?: number, length?: number) => QuillDeltaLike;
  setContents: (delta: QuillDeltaLike | QuillDeltaOp[], source?: string) => QuillDeltaLike;
  updateContents: (delta: QuillDeltaLike | QuillDeltaOp[], source?: string) => QuillDeltaLike;
  getSemanticHTML: (index?: number, length?: number) => string;
  getText: (index?: number, length?: number) => string;
  getLength: () => number;
  getSelection: (focus?: boolean) => QuillRangeLike | null;
  setSelection: (
    index: number | QuillRangeLike | null,
    length?: number | string,
    source?: string,
  ) => void;
  getFormat: (index?: number | QuillRangeLike, length?: number) => Record<string, any>;
  format: (name: string, value: any, source?: string) => QuillDeltaLike;
  formatText: (
    index: number,
    length: number,
    name: string | Record<string, any>,
    value?: any,
    source?: string,
  ) => QuillDeltaLike;
  formatLine: (
    index: number,
    length: number,
    name: string | Record<string, any>,
    value?: any,
    source?: string,
  ) => QuillDeltaLike;
  removeFormat: (index: number, length: number, source?: string) => QuillDeltaLike;
  insertText: (
    index: number,
    text: string,
    formats?: Record<string, any> | string,
    value?: any,
    source?: string,
  ) => QuillDeltaLike;
  insertEmbed: (index: number, type: string, value: any, source?: string) => QuillDeltaLike;
  deleteText: (index: number, length: number, source?: string) => QuillDeltaLike;
  getLine: (index: number) => [any, number];
  getLines: (index?: number, length?: number) => any[];
  getLeaf: (index: number) => [any, number];
  getIndex: (blot: any) => number;
  getBounds: (index: number, length?: number) => QuillBoundsLike | null;
  hasFocus: () => boolean;
  focus: () => void;
  blur: () => void;
  isEnabled: () => boolean;
  enable: (enabled?: boolean) => void;
  on: (eventName: string, handler: (...args: any[]) => void) => void;
  off: (eventName: string, handler: (...args: any[]) => void) => void;
}

export type QuillListValue = "bullet" | "ordered" | "checked" | "unchecked";

export const QUILL_SUPPORTED_MARKS = new Set<string>([
  "bold",
  "italic",
  "underline",
  "strike",
  "code",
  "superscript",
  "subscript",
  "highlight",
  "link",
]);

export const QUILL_SUPPORTED_NODES = new Set<string>([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
]);

export const QUILL_SUPPORTED_EXTENSIONS = new Set<string>([
  "textAlign",
  "history",
  ...QUILL_SUPPORTED_NODES,
  ...QUILL_SUPPORTED_MARKS,
]);

export const QUILL_BLOCK_FORMAT_KEYS = new Set([
  "header",
  "blockquote",
  "code-block",
  "list",
  "indent",
  "align",
]);

const VALID_ALIGNS = new Set<TextAlign>(["left", "center", "right", "justify"]);

// ---------------------------------------------------------------------------
// Selection Helper (preserves last known range when toolbar popovers steal focus)
// ---------------------------------------------------------------------------

export function getQuillEffectiveRange(
  quill: QuillInstanceLike,
  fallbackSelection: QuillRangeLike | null,
): QuillRangeLike {
  const live = quill.getSelection();
  if (live) return live;

  const maxIndex = Math.max(0, quill.getLength() - 1);
  if (fallbackSelection) {
    const index = Math.max(0, Math.min(fallbackSelection.index, maxIndex));
    const length = Math.max(0, Math.min(fallbackSelection.length, maxIndex - index));
    return { index, length };
  }

  return { index: 0, length: 0 };
}

// ---------------------------------------------------------------------------
// Native Quill Clipboard Matchers & Cross-Editor Semantic HTML Boundary
// ---------------------------------------------------------------------------

/**
 * Builds native Quill v2 `modules.clipboard.matchers` so HTML transferred from
 * Tiptap, ProseMirror, or Slate (including `<mark>` highlights, `<li data-checked>`
 * task items, and `<pre><code>` blocks) converts cleanly into Quill's built-in formats.
 */
export function createQuillClipboardMatchers(DeltaClass: any): Array<[string, (node: Node, delta: any) => any]> {
  const setLineFormat = (delta: any, format: string, value: any) => {
    const next = new DeltaClass();
    for (const op of delta.ops ?? []) {
      if (typeof op.insert === "string" && op.insert.includes("\n")) {
        const parts = op.insert.split("\n");
        for (let i = 0; i < parts.length; i++) {
          const segment = parts[i];
          if (segment.length > 0) {
            next.insert(segment, op.attributes ? { ...op.attributes } : undefined);
          }
          if (i < parts.length - 1) {
            next.insert("\n", { ...(op.attributes ?? {}), [format]: value });
          }
        }
      } else {
        next.push(op);
      }
    }
    return next;
  };

  return [
    // Ignore Tiptap/Slate taskItem checkbox <label> chrome
    [
      'li[data-type="taskItem"] > label',
      () => new DeltaClass(),
    ],
    // Map Tiptap/ProseMirror/Slate task items `<li data-checked="true|false">` to Quill native `list`
    [
      "li[data-checked]",
      (node: Node, delta: any) => {
        const el = node as HTMLElement;
        const checked = el.getAttribute("data-checked") === "true";
        return setLineFormat(delta, "list", checked ? "checked" : "unchecked");
      },
    ],
    // Map Quill's own semantic `<li data-list="...">` when re-importing
    [
      "li[data-list]",
      (node: Node, delta: any) => {
        const el = node as HTMLElement;
        const listVal = el.getAttribute("data-list");
        if (
          listVal === "checked" ||
          listVal === "unchecked" ||
          listVal === "bullet" ||
          listVal === "ordered"
        ) {
          return setLineFormat(delta, "list", listVal);
        }
        return delta;
      },
    ],
    // Map `<mark data-color="..." style="background-color: ...">` to Quill native `background`
    [
      "mark",
      (node: Node, delta: any) => {
        const el = node as HTMLElement;
        const bg =
          el.getAttribute("data-color") ||
          el.style?.backgroundColor ||
          "var(--tt-color-highlight-yellow)";
        const next = new DeltaClass();
        for (const op of delta.ops ?? []) {
          if (op.insert) {
            const attrs: Record<string, any> = { ...(op.attributes ?? {}), background: bg };
            // Avoid leaking `color: inherit` emitted on Tiptap <mark> elements
            if (attrs.color === "inherit") {
              delete attrs.color;
            }
            next.insert(op.insert, attrs);
          } else {
            next.push(op);
          }
        }
        return next;
      },
    ],
    // Strip inline `code` mark inside `<pre><code>` so Quill creates clean native `code-block` lines
    [
      "pre > code",
      (_node: Node, delta: any) => {
        const next = new DeltaClass();
        for (const op of delta.ops ?? []) {
          if (op.attributes && "code" in op.attributes) {
            const { code: _removed, ...rest } = op.attributes;
            next.insert(op.insert, Object.keys(rest).length > 0 ? rest : undefined);
          } else {
            next.push(op);
          }
        }
        return next;
      },
    ],
  ];
}

/**
 * Exports standard cross-editor semantic HTML from Quill's native `getSemanticHTML()`,
 * normalizing Quill's `.ql-align-*`, `span[style*="background-color"]`, `<li data-list="checked|unchecked">`,
 * `<pre>`, and `&nbsp;` text spaces so Tiptap, ProseMirror, and Slate parse it cleanly.
 */
export function exportQuillSemanticHTML(quill: QuillInstanceLike): string {
  const rawHtml = quill.getSemanticHTML();
  if (!rawHtml) return "";

  if (typeof DOMParser === "undefined") {
    return rawHtml;
  }

  const doc = new DOMParser().parseFromString(rawHtml, "text/html");
  const body = doc.body;

  // 1. Replace &nbsp; emitted by Quill's getSemanticHTML with regular spaces outside <pre>
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let textNode: Node | null;
  while ((textNode = walker.nextNode())) {
    if (!textNode.parentElement?.closest("pre") && textNode.nodeValue) {
      textNode.nodeValue = textNode.nodeValue.replace(/\u00a0/g, " ");
    }
  }

  // 2. Convert Quill `.ql-align-*` classes to inline `style="text-align: ..."`
  for (const align of ["left", "center", "right", "justify"] as const) {
    const className = `ql-align-${align}`;
    body.querySelectorAll(`.${className}`).forEach((el) => {
      const htmlEl = el as HTMLElement;
      htmlEl.classList.remove(className);
      if (htmlEl.classList.length === 0) {
        htmlEl.removeAttribute("class");
      }
      htmlEl.style.textAlign = align;
    });
  }

  // 3. Convert `<span style="background-color: ...">` into `<mark data-color="..." style="background-color: ...">`
  const bgSpans = Array.from(body.querySelectorAll("span")).filter(
    (span) => Boolean(span.style?.backgroundColor),
  );
  for (const span of bgSpans) {
    const bg = span.style.backgroundColor;
    const mark = doc.createElement("mark");
    mark.setAttribute("data-color", bg);
    mark.style.backgroundColor = bg;
    mark.style.color = "inherit";
    while (span.firstChild) {
      mark.appendChild(span.firstChild);
    }
    span.replaceWith(mark);
  }

  // 4. Normalize Quill task lists (`<ul><li data-list="checked|unchecked">`) into standard taskList HTML
  const lists = Array.from(body.querySelectorAll("ul, ol"));
  for (const listEl of lists) {
    const taskItems = Array.from(listEl.children).filter((child) => {
      const dl = child.getAttribute("data-list");
      return dl === "checked" || dl === "unchecked";
    });
    if (taskItems.length === 0) continue;

    listEl.setAttribute("data-type", "taskList");
    for (const li of taskItems) {
      const isChecked = li.getAttribute("data-list") === "checked";
      li.removeAttribute("data-list");
      li.setAttribute("data-type", "taskItem");
      li.setAttribute("data-checked", String(isChecked));
      // Wrap direct inline contents in <p> for clean compatibility with Tiptap/ProseMirror/Slate
      const hasBlockChild = Array.from(li.children).some((c) =>
        ["P", "DIV", "UL", "OL"].includes(c.tagName),
      );
      if (!hasBlockChild) {
        const p = doc.createElement("p");
        while (li.firstChild) {
          p.appendChild(li.firstChild);
        }
        li.appendChild(p);
      }
    }
  }

  // Merge adjacent `<ul data-type="taskList">` lists that Quill's getSemanticHTML splits between checked/unchecked items
  const taskLists = Array.from(body.querySelectorAll('ul[data-type="taskList"]'));
  for (const ul of taskLists) {
    if (!ul.parentNode) continue;
    let next = ul.nextElementSibling;
    while (next && next.tagName === "UL" && next.getAttribute("data-type") === "taskList") {
      const sibling = next;
      next = sibling.nextElementSibling;
      while (sibling.firstChild) {
        ul.appendChild(sibling.firstChild);
      }
      sibling.remove();
    }
  }

  // 5. Normalize `<pre>...</pre>` into `<pre><code>...</code></pre>` (trimming Quill's wrapper newlines)
  const pres = Array.from(body.querySelectorAll("pre"));
  for (const pre of pres) {
    if (pre.querySelector(":scope > code")) continue;
    const rawText = (pre.textContent ?? "").replace(/^\n/, "").replace(/\n$/, "");
    pre.textContent = "";
    const code = doc.createElement("code");
    code.textContent = rawText;
    pre.appendChild(code);
  }

  return body.innerHTML;
}

// ---------------------------------------------------------------------------
// Native Quill Format Queries & Commands
// ---------------------------------------------------------------------------

export function isQuillFeatureActive(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
  name: string | null,
  attributes?: Record<string, any>,
): boolean {
  const formats = quill.getFormat(range.index, range.length);

  if (!name) {
    if (attributes && "textAlign" in attributes && attributes.textAlign) {
      return isQuillTextAlignActive(formats, attributes.textAlign as TextAlign);
    }
    return false;
  }

  switch (name) {
    case "heading": {
      if (!formats.header) return false;
      if (attributes && "level" in attributes) {
        return Number(formats.header) === Number(attributes.level);
      }
      return true;
    }

    case "paragraph":
      return !formats.header && !formats.blockquote && !formats["code-block"] && !formats.list;

    case "blockquote":
      return Boolean(formats.blockquote);

    case "codeBlock":
    case "code-block":
      return Boolean(formats["code-block"]);

    case "bulletList":
      return formats.list === "bullet";

    case "orderedList":
      return formats.list === "ordered";

    case "taskList":
    case "taskItem":
      if (attributes && "checked" in attributes) {
        return formats.list === (attributes.checked ? "checked" : "unchecked");
      }
      return formats.list === "checked" || formats.list === "unchecked";

    case "listItem":
      return formats.list === "bullet" || formats.list === "ordered";

    case "superscript":
      return formats.script === "super";

    case "subscript":
      return formats.script === "sub";

    case "highlight": {
      if (!formats.background) return false;
      if (attributes && "color" in attributes && attributes.color) {
        return formats.background === attributes.color;
      }
      return true;
    }

    case "link": {
      if (!formats.link) return false;
      if (attributes && "href" in attributes && attributes.href) {
        return formats.link === attributes.href;
      }
      return true;
    }

    default:
      return Boolean(formats[name]);
  }
}

export function isQuillTextAlignActive(
  formats: Record<string, any>,
  align: TextAlign,
): boolean {
  if (formats["code-block"]) return false;
  const currentAlign = formats.align ? String(formats.align) : "left";
  return currentAlign === align;
}

export function canSetQuillMark(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
  markName: string,
): boolean {
  if (!QUILL_SUPPORTED_MARKS.has(markName)) return false;
  const formats = quill.getFormat(range.index, range.length);
  if (formats["code-block"]) return false;
  if (markName !== "code" && formats.code) return false;
  return true;
}

export function applyQuillMark(
  quill: QuillInstanceLike,
  name: string,
  attributes?: Record<string, any>,
): void {
  switch (name) {
    case "superscript":
      quill.format("script", "super", "user");
      return;
    case "subscript":
      quill.format("script", "sub", "user");
      return;
    case "highlight": {
      const color =
        attributes?.color ??
        (typeof attributes === "string" ? attributes : "var(--tt-color-highlight-yellow)");
      quill.format("background", color, "user");
      return;
    }
    case "link": {
      const href = attributes?.href;
      if (typeof href === "string" && href.length > 0) {
        quill.format("link", href, "user");
      }
      return;
    }
    case "code": {
      for (const other of ["bold", "italic", "underline", "strike", "script", "background", "link"]) {
        quill.format(other, false, "user");
      }
      quill.format("code", true, "user");
      return;
    }
    default:
      quill.format(name, true, "user");
  }
}

export function unsetQuillMark(quill: QuillInstanceLike, name: string): void {
  switch (name) {
    case "superscript":
    case "subscript":
      quill.format("script", false, "user");
      return;
    case "highlight":
      quill.format("background", false, "user");
      return;
    default:
      quill.format(name, false, "user");
  }
}

export function extendQuillSelectionToMarkRange(
  quill: QuillInstanceLike,
  markName: string,
  fallbackSelection: QuillRangeLike | null,
): QuillRangeLike | null {
  const range = getQuillEffectiveRange(quill, fallbackSelection);
  if (range.length > 0) return range;

  const quillFormatKey =
    markName === "highlight"
      ? "background"
      : markName === "superscript" || markName === "subscript"
        ? "script"
        : markName;

  const currentFormats = quill.getFormat(range.index, 0);
  if (!currentFormats[quillFormatKey]) return range;

  const docLen = Math.max(0, quill.getLength() - 1);
  let start = range.index;
  while (start > 0 && Boolean(quill.getFormat(start - 1, 1)[quillFormatKey])) {
    start--;
  }

  let end = range.index;
  while (end < docLen && Boolean(quill.getFormat(end, 1)[quillFormatKey])) {
    end++;
  }

  if (end > start) {
    quill.setSelection(start, end - start, "silent");
    return { index: start, length: end - start };
  }

  return range;
}

export function setQuillBlockType(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
  adapterNodeName: string,
  attributes: Record<string, any> = {},
  disableCopyAttrib: boolean = false,
): boolean {
  const currentFormats = quill.getFormat(range.index, range.length);
  const preservedAlign = !disableCopyAttrib ? (currentFormats.align ?? false) : false;

  const targetAlign =
    attributes.textAlign && attributes.textAlign !== "left"
      ? attributes.textAlign
      : attributes.textAlign === "left"
        ? false
        : preservedAlign;

  // Reset mutually exclusive block formats first
  quill.formatLine(range.index, range.length, {
    header: false,
    blockquote: false,
    "code-block": false,
    list: false,
    indent: false,
    align: adapterNodeName === "codeBlock" ? false : targetAlign,
  }, "user");

  switch (adapterNodeName) {
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(attributes.level ?? 1)));
      quill.formatLine(range.index, range.length, "header", level, "user");
      return true;
    }
    case "codeBlock":
    case "code-block":
      quill.formatLine(range.index, range.length, "code-block", attributes.language || true, "user");
      return true;
    case "blockquote":
      quill.formatLine(range.index, range.length, "blockquote", true, "user");
      return true;
    case "paragraph":
    default:
      return true;
  }
}

export function clearQuillBlockFormats(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
): void {
  quill.formatLine(range.index, range.length, {
    header: false,
    blockquote: false,
    "code-block": false,
    list: false,
    indent: false,
    align: false,
  }, "user");
}

export function liftQuillListItem(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
): boolean {
  const formats = quill.getFormat(range.index, range.length);
  if (!formats.list) return false;

  const indent = Number(formats.indent ?? 0);
  if (indent > 0) {
    quill.formatLine(range.index, range.length, "indent", indent - 1 || false, "user");
  } else {
    quill.formatLine(range.index, range.length, "list", false, "user");
  }
  return true;
}

export function toggleQuillList(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
  adapterListType: string,
  attributes?: Record<string, any>,
): boolean {
  const formats = quill.getFormat(range.index, range.length);
  const targetVal: QuillListValue =
    adapterListType === "orderedList"
      ? "ordered"
      : adapterListType === "taskList"
        ? attributes?.checked
          ? "checked"
          : "unchecked"
        : "bullet";

  const isSameFamily =
    (targetVal === "ordered" && formats.list === "ordered") ||
    (targetVal === "bullet" && formats.list === "bullet") ||
    ((targetVal === "checked" || targetVal === "unchecked") &&
      (formats.list === "checked" || formats.list === "unchecked"));

  if (isSameFamily) {
    return liftQuillListItem(quill, range);
  }

  quill.formatLine(range.index, range.length, {
    header: false,
    "code-block": false,
    blockquote: false,
    list: targetVal,
  }, "user");
  return true;
}

export function canSetQuillTextAlign(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
  align: TextAlign,
): boolean {
  if (!VALID_ALIGNS.has(align)) return false;
  const formats = quill.getFormat(range.index, range.length);
  return !formats["code-block"];
}

export function setQuillTextAlign(
  quill: QuillInstanceLike,
  range: QuillRangeLike,
  align: TextAlign,
): boolean {
  if (!canSetQuillTextAlign(quill, range, align)) return false;
  // Quill's default alignment is `left` (represented by `false`/absent)
  quill.formatLine(range.index, range.length, "align", align === "left" ? false : align, "user");
  return true;
}
