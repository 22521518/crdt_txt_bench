import { Element as SlateElement, Text as SlateText, type Descendant } from "slate";
import type { TextAlign } from "../richtext-transaction";
import {
  createEmptyParagraph,
  type SlateCustomElement,
  type SlateCustomText,
  type SlateLinkData,
} from "./slate-types";

const VALID_ALIGNS = new Set<TextAlign>(["left", "center", "right", "justify"]);

function escapeHTML(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(value: string): string {
  return escapeHTML(value).replace(/'/g, "&#39;");
}

function alignAttr(align?: TextAlign): string {
  if (!align || !VALID_ALIGNS.has(align)) return "";
  return ` style="text-align: ${align}"`;
}

function serializeLeafToHTML(leaf: SlateCustomText): string {
  let html = escapeHTML(leaf.text);
  if (html.length === 0) return "";

  if (leaf.code) html = `<code>${html}</code>`;
  if (leaf.bold) html = `<strong>${html}</strong>`;
  if (leaf.italic) html = `<em>${html}</em>`;
  if (leaf.underline) html = `<u>${html}</u>`;
  if (leaf.strike) html = `<s>${html}</s>`;
  if (leaf.superscript) html = `<sup>${html}</sup>`;
  if (leaf.subscript) html = `<sub>${html}</sub>`;
  if (leaf.highlight) {
    const color = escapeAttr(leaf.highlight);
    html = `<mark data-color="${color}" style="background-color: ${color}; color: inherit">${html}</mark>`;
  }
  if (leaf.link?.href) {
    const href = escapeAttr(leaf.link.href);
    const target = escapeAttr(leaf.link.target ?? "_blank");
    const rel = escapeAttr(leaf.link.rel ?? "noopener noreferrer nofollow");
    const classAttr = leaf.link.class ? ` class="${escapeAttr(leaf.link.class)}"` : "";
    html = `<a target="${target}" rel="${rel}"${classAttr} href="${href}">${html}</a>`;
  }

  return html;
}

function serializeNodeToHTML(node: Descendant): string {
  if (SlateText.isText(node)) {
    return serializeLeafToHTML(node as SlateCustomText);
  }

  const el = node as SlateCustomElement;
  const childrenHTML = el.children.map(serializeNodeToHTML).join("");

  switch (el.type) {
    case "paragraph":
      return `<p${alignAttr(el.align)}>${childrenHTML}</p>`;

    case "heading": {
      const level = Math.min(6, Math.max(1, el.level || 1));
      return `<h${level}${alignAttr(el.align)}>${childrenHTML}</h${level}>`;
    }

    case "blockquote":
      return `<blockquote>${childrenHTML}</blockquote>`;

    case "code-block": {
      const plainText = extractPlainText(el.children);
      const langClass = el.language ? ` class="language-${escapeAttr(el.language)}"` : "";
      return `<pre><code${langClass}>${escapeHTML(plainText)}</code></pre>`;
    }

    case "bulleted-list":
      return `<ul>${childrenHTML}</ul>`;

    case "numbered-list":
      return `<ol>${childrenHTML}</ol>`;

    case "task-list":
      return `<ul data-type="taskList">${childrenHTML}</ul>`;

    case "list-item":
      return `<li>${childrenHTML}</li>`;

    case "task-item": {
      const checked = Boolean(el.checked);
      return `<li data-type="taskItem" data-checked="${checked}">${childrenHTML}</li>`;
    }

    default:
      return `<p>${childrenHTML}</p>`;
  }
}

function extractPlainText(nodes: Descendant[]): string {
  return nodes
    .map((node) => {
      if (SlateText.isText(node)) return node.text;
      if (SlateElement.isElement(node)) return extractPlainText(node.children);
      return "";
    })
    .join("");
}

/**
 * Serializes native Slate `Descendant[]` directly into standard semantic HTML
 * for runtime content transfer across adapters.
 */
export function serializeSlateToHTML(nodes: Descendant[]): string {
  if (!Array.isArray(nodes) || nodes.length === 0) return "<p></p>";
  return nodes.map(serializeNodeToHTML).join("");
}

// ---------------------------------------------------------------------------
// Native DOM HTML -> Slate Deserializer
// ---------------------------------------------------------------------------

type InheritedMarks = Omit<SlateCustomText, "text">;

function parseAlignFromElement(el: HTMLElement): TextAlign | undefined {
  const inlineAlign = el.style?.textAlign?.trim().toLowerCase() as TextAlign | undefined;
  if (inlineAlign && VALID_ALIGNS.has(inlineAlign)) return inlineAlign;

  if (el.classList.contains("ql-align-center")) return "center";
  if (el.classList.contains("ql-align-right")) return "right";
  if (el.classList.contains("ql-align-justify")) return "justify";
  if (el.classList.contains("ql-align-left")) return "left";

  const alignAttrVal = el.getAttribute("align")?.trim().toLowerCase() as TextAlign | undefined;
  if (alignAttrVal && VALID_ALIGNS.has(alignAttrVal)) return alignAttrVal;

  return undefined;
}

function isBlockElementNode(node: Descendant): node is SlateCustomElement {
  return SlateElement.isElement(node);
}

function ensureNonEmptyChildren(children: Descendant[]): Descendant[] {
  return children.length > 0 ? children : [{ text: "" }];
}

function normalizeContainerChildren(children: Descendant[], align?: TextAlign): Descendant[] {
  const result: Descendant[] = [];
  let pendingInlines: Descendant[] = [];

  const flushInlines = () => {
    if (pendingInlines.length === 0) return;
    const hasNonWhitespace = pendingInlines.some(
      (n) => !SlateText.isText(n) || n.text.length > 0,
    );
    if (hasNonWhitespace) {
      result.push({
        type: "paragraph",
        ...(align ? { align } : {}),
        children: pendingInlines,
      } as SlateCustomElement);
    }
    pendingInlines = [];
  };

  for (const child of children) {
    if (isBlockElementNode(child)) {
      flushInlines();
      result.push(child);
    } else {
      pendingInlines.push(child);
    }
  }
  flushInlines();

  return result.length > 0 ? result : [createEmptyParagraph(align)];
}

function collectInlineLeaves(nodes: Descendant[]): SlateCustomText[] {
  const leaves: SlateCustomText[] = [];
  const walk = (items: Descendant[]) => {
    for (const item of items) {
      if (SlateText.isText(item)) {
        leaves.push(item as SlateCustomText);
      } else if (SlateElement.isElement(item)) {
        walk(item.children);
      }
    }
  };
  walk(nodes);
  return leaves.length > 0 ? leaves : [{ text: "" }];
}

function deserializeDOMNode(domNode: Node, marks: InheritedMarks): Descendant[] {
  if (domNode.nodeType === Node.TEXT_NODE) {
    const raw = domNode.textContent ?? "";
    // Ignore pure formatting whitespace between block tags
    if (!raw) return [];
    const text = raw.replace(/\u00a0/g, " ");
    return [{ text, ...marks } as SlateCustomText];
  }

  if (domNode.nodeType !== Node.ELEMENT_NODE) {
    return [];
  }

  const el = domNode as HTMLElement;
  const tag = el.tagName.toLowerCase();

  // Skip interactive task checkbox chrome emitted by Tiptap/ProseMirror or Quill UI spans
  if (
    (tag === "label" && el.parentElement?.getAttribute("data-type") === "taskItem") ||
    (tag === "span" && el.classList.contains("ql-ui")) ||
    tag === "style" ||
    tag === "script"
  ) {
    return [];
  }

  if (tag === "br") {
    // Ignore trailing ProseMirror/Quill sentinel <br> inside empty blocks
    if (el.classList.contains("ProseMirror-trailingBreak") || el.parentElement?.childNodes.length === 1) {
      return [];
    }
    return [{ text: "\n", ...marks } as SlateCustomText];
  }

  // Merge inline marks from tag and inline CSS
  const nextMarks: InheritedMarks = { ...marks };

  if (tag === "strong" || tag === "b") nextMarks.bold = true;
  if (tag === "em" || tag === "i") nextMarks.italic = true;
  if (tag === "u") nextMarks.underline = true;
  if (tag === "s" || tag === "del" || tag === "strike") nextMarks.strike = true;
  if (tag === "code" && el.parentElement?.tagName.toLowerCase() !== "pre") {
    nextMarks.code = true;
  }
  if (tag === "sup") nextMarks.superscript = true;
  if (tag === "sub") nextMarks.subscript = true;

  if (tag === "mark") {
    const color =
      el.getAttribute("data-color") ||
      el.style?.backgroundColor ||
      "var(--tt-color-highlight-yellow)";
    nextMarks.highlight = color;
  } else if (tag === "span" && el.style?.backgroundColor) {
    nextMarks.highlight = el.style.backgroundColor;
  }

  if (tag === "a") {
    const href = el.getAttribute("href");
    if (href) {
      const linkData: SlateLinkData = {
        href,
        target: el.getAttribute("target") ?? "_blank",
        rel: el.getAttribute("rel") ?? "noopener noreferrer nofollow",
        class: el.getAttribute("class") ?? null,
      };
      nextMarks.link = linkData;
    }
  }

  // Inline styles on generic spans
  if (el.style) {
    const fw = el.style.fontWeight;
    if (fw === "bold" || Number(fw) >= 700) nextMarks.bold = true;
    if (el.style.fontStyle === "italic") nextMarks.italic = true;
    const td = el.style.textDecoration || "";
    if (td.includes("underline")) nextMarks.underline = true;
    if (td.includes("line-through")) nextMarks.strike = true;
  }

  // Handle code blocks (<pre> or Quill .ql-code-block-container)
  if (tag === "pre" || el.classList.contains("ql-code-block-container")) {
    let rawCode = "";
    let language: string | null = null;
    const codeChild = el.querySelector(":scope > code");
    if (codeChild) {
      rawCode = codeChild.textContent ?? "";
      const langClass = Array.from(codeChild.classList).find((c) => c.startsWith("language-"));
      language = langClass ? langClass.slice("language-".length) : null;
    } else if (el.classList.contains("ql-code-block-container")) {
      const codeLines = Array.from(el.querySelectorAll(":scope > .ql-code-block"));
      rawCode = codeLines.map((line) => line.textContent ?? "").join("\n");
    } else {
      rawCode = (el.textContent ?? "").replace(/^\n|\n$/g, "");
    }
    return [
      {
        type: "code-block",
        language,
        children: [{ text: rawCode }],
      } as SlateCustomElement,
    ];
  }

  // Recurse into children
  const childNodes: Descendant[] = [];
  for (const child of Array.from(el.childNodes)) {
    childNodes.push(...deserializeDOMNode(child, nextMarks));
  }

  // Headings
  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]) as 1 | 2 | 3 | 4 | 5 | 6;
    const align = parseAlignFromElement(el);
    return [
      {
        type: "heading",
        level,
        ...(align ? { align } : {}),
        children: collectInlineLeaves(childNodes),
      } as SlateCustomElement,
    ];
  }

  // Paragraphs
  if (tag === "p") {
    const align = parseAlignFromElement(el);
    return [
      {
        type: "paragraph",
        ...(align ? { align } : {}),
        children: collectInlineLeaves(childNodes),
      } as SlateCustomElement,
    ];
  }

  // Blockquotes
  if (tag === "blockquote") {
    return [
      {
        type: "blockquote",
        children: normalizeContainerChildren(childNodes),
      } as SlateCustomElement,
    ];
  }

  // Lists (<ul>, <ol>, including Tiptap taskList & Quill data-list)
  if (tag === "ul" || tag === "ol") {
    const isTiptapTaskList = el.getAttribute("data-type") === "taskList";
    const liChildren = Array.from(el.children).filter(
      (c) => c.tagName.toLowerCase() === "li",
    ) as HTMLElement[];

    // Quill's semantic HTML can emit mixed or data-list="checked|unchecked|bullet|ordered" items
    const hasQuillTaskItems = liChildren.some((li) => {
      const dl = li.getAttribute("data-list");
      return dl === "checked" || dl === "unchecked" || li.hasAttribute("data-checked");
    });

    const listType =
      isTiptapTaskList || hasQuillTaskItems
        ? "task-list"
        : tag === "ol"
          ? "numbered-list"
          : "bulleted-list";

    const items = childNodes.filter(
      (n): n is SlateCustomElement =>
        SlateElement.isElement(n) &&
        ((n as SlateCustomElement).type === "list-item" ||
          (n as SlateCustomElement).type === "task-item"),
    );

    if (items.length === 0) return [];

    // Align item types with container list type
    const normalizedItems = items.map((item) => {
      if (listType === "task-list" && item.type !== "task-item") {
        return {
          type: "task-item",
          checked: false,
          children: item.children,
        } as SlateCustomElement;
      }
      if (listType !== "task-list" && item.type === "task-item") {
        return {
          type: "list-item",
          children: item.children,
        } as SlateCustomElement;
      }
      return item;
    });

    return [
      {
        type: listType,
        children: normalizedItems,
      } as SlateCustomElement,
    ];
  }

  // List items (<li>)
  if (tag === "li") {
    const dataType = el.getAttribute("data-type");
    const dataChecked = el.getAttribute("data-checked");
    const dataList = el.getAttribute("data-list");
    const isTask =
      dataType === "taskItem" ||
      dataChecked !== null ||
      dataList === "checked" ||
      dataList === "unchecked";

    const align = parseAlignFromElement(el);
    const normalized = normalizeContainerChildren(childNodes, align);

    if (isTask) {
      const checked = dataChecked === "true" || dataList === "checked";
      return [
        {
          type: "task-item",
          checked,
          children: normalized,
        } as SlateCustomElement,
      ];
    }

    return [
      {
        type: "list-item",
        children: normalized,
      } as SlateCustomElement,
    ];
  }

  // Transparent wrapper elements (<div> inside taskItem, <span>, <strong>, <a>, etc.)
  return childNodes;
}

/**
 * Deserializes standard HTML directly into native Slate `Descendant[]` using the
 * browser's native `DOMParser` (SSR-safe).
 */
export function deserializeHTMLToSlate(html: string): Descendant[] {
  if (!html || typeof html !== "string") {
    return [createEmptyParagraph()];
  }

  if (typeof DOMParser === "undefined") {
    const plain = html.replace(/<[^>]+>/g, "").trim();
    return [{ type: "paragraph", children: [{ text: plain }] } as SlateCustomElement];
  }

  const parsed = new DOMParser().parseFromString(html, "text/html");
  const rawNodes: Descendant[] = [];
  for (const child of Array.from(parsed.body.childNodes)) {
    rawNodes.push(...deserializeDOMNode(child, {}));
  }

  const blocks = normalizeContainerChildren(rawNodes);
  return ensureNonEmptyChildren(blocks);
}
