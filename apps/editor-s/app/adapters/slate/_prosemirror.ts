import React from "react";
import { DOMParser as PMDOMParser, type DOMOutputSpec, type MarkType, type NodeType, type Schema } from "prosemirror-model";
import { Editor as SlateEditor, Element as SlateElement, Node as SlateNode, Range as SlateRange, Text as SlateText, Transforms, type Descendant, type Path, type Point } from "slate";
import { ReactEditor, type RenderElementProps, type RenderLeafProps } from "slate-react";
import { objectIncludes } from "@/libs/objecttype.utils";
import { elementFromString } from "../prosemirror/document.util";
import { getHTMLFromFragment } from "../prosemirror/schema-model.util";

/**
 * Slate Element shape aligned with ProseMirror's `{ type, attrs, content }` model.
 */
export interface ProseMirrorMappedElement {
  type: string;
  attrs?: Record<string, any>;
  children: Descendant[];
}

/**
 * Slate Text leaf shape where active ProseMirror marks are stored by mark name.
 * Boolean `true` for marks without attrs (e.g. `bold`), or an attrs object (e.g. `link`, `highlight`).
 */
export interface ProseMirrorMappedText {
  text: string;
  [markName: string]: any;
}

export type ProseMirrorElementOverride = (
  props: RenderElementProps,
  defaultRender: () => React.ReactElement,
) => React.ReactElement;

export type ProseMirrorMarkOverride = (
  children: React.ReactNode,
  markValue: any,
  props: RenderLeafProps,
  defaultRender: () => React.ReactElement,
) => React.ReactElement;

export interface ProseMirrorSlateSchemaBridgeOptions {
  schema: Schema;
  elementOverrides?: Record<string, ProseMirrorElementOverride>;
  markOverrides?: Record<string, ProseMirrorMarkOverride>;
}

/**
 * HTML void tags that cannot accept React children.
 */
const HTML_VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const HTML_TO_REACT_ATTR_MAP: Record<string, string> = {
  class: "className",
  for: "htmlFor",
  tabindex: "tabIndex",
  readonly: "readOnly",
  colspan: "colSpan",
  rowspan: "rowSpan",
  contenteditable: "contentEditable",
  spellcheck: "spellCheck",
  autocapitalize: "autoCapitalize",
  autocomplete: "autoComplete",
  autofocus: "autoFocus",
};

/**
 * Converts a CSS inline style string (from ProseMirror `toDOM`) into a React `CSSProperties` object.
 */
export function parseCssStyleString(styleText: string): React.CSSProperties {
  const style: Record<string, string> = {};
  for (const declaration of styleText.split(";")) {
    const colonIdx = declaration.indexOf(":");
    if (colonIdx === -1) continue;
    const rawProp = declaration.slice(0, colonIdx).trim();
    const value = declaration.slice(colonIdx + 1).trim();
    if (!rawProp || !value) continue;

    // Convert kebab-case to camelCase (preserving CSS custom properties `--*`)
    const prop = rawProp.startsWith("--")
      ? rawProp
      : rawProp.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());

    style[prop] = value;
  }
  return style as React.CSSProperties;
}

/**
 * Converts HTML DOM attributes from ProseMirror `DOMOutputSpec` into React-compatible props.
 */
export function htmlAttrsToReactProps(
  tagName: string,
  attrs?: Record<string, any> | null,
): Record<string, any> {
  if (!attrs) return {};
  const reactProps: Record<string, any> = {};

  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;

    if (key === "style" && typeof value === "string") {
      reactProps.style = parseCssStyleString(value);
      continue;
    }

    if (tagName === "input" && key === "checked") {
      reactProps.checked = Boolean(value);
      // Avoid React controlled-input warning when rendered without an explicit onChange override
      reactProps.readOnly = true;
      continue;
    }

    const mappedKey = HTML_TO_REACT_ATTR_MAP[key] ?? key;
    reactProps[mappedKey] = value;
  }

  return reactProps;
}

function isPlainAttrObject(value: unknown): value is Record<string, any> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(typeof HTMLElement !== "undefined" && value instanceof HTMLElement) &&
    !("dom" in value)
  );
}

function specContainsHole(spec: DOMOutputSpec): boolean {
  if (spec === 0) return true;
  if (!Array.isArray(spec)) return false;
  for (let i = 1; i < spec.length; i++) {
    const item = spec[i];
    if (item === 0) return true;
    if (Array.isArray(item) && specContainsHole(item as DOMOutputSpec)) return true;
  }
  return false;
}

function normalizeTagName(rawTag: string): string {
  // ProseMirror allows "namespace tag", e.g. "http://www.w3.org/2000/svg svg"
  const spaceIdx = rawTag.indexOf(" ");
  return spaceIdx === -1 ? rawTag : rawTag.slice(spaceIdx + 1);
}

/**
 * Compiles a ProseMirror `DOMOutputSpec` into a React element tree,
 * inserting `slateChildren` at the `0` hole and spreading `rootAttributes` on the root node.
 */
export function compileDOMOutputSpecToReact(
  spec: DOMOutputSpec,
  options: {
    slateChildren?: React.ReactNode;
    rootAttributes?: Record<string, any>;
    isVoid?: boolean;
    isInline?: boolean;
    key?: string;
  } = {},
): React.ReactElement {
  const { slateChildren, rootAttributes, isVoid = false, isInline = false, key } = options;

  if (typeof spec === "string") {
    return React.createElement(
      isInline ? "span" : "div",
      { ...rootAttributes, key },
      spec,
      slateChildren,
    );
  }

  if (!Array.isArray(spec)) {
    // Fallback for imperative `{ dom, contentDOM }` or raw DOM node specs
    const fallbackTag = isInline ? "span" : "div";
    return React.createElement(fallbackTag, { ...rootAttributes, key }, slateChildren);
  }

  const tagName = normalizeTagName(String(spec[0]));
  const hasAttrs = spec.length > 1 && isPlainAttrObject(spec[1]);
  const rawAttrs = hasAttrs ? (spec[1] as Record<string, any>) : undefined;
  const childStartIndex = hasAttrs ? 2 : 1;
  const specChildren = spec.slice(childStartIndex);

  const props = htmlAttrsToReactProps(tagName, rawAttrs);
  if (key !== undefined) {
    props.key = key;
  }

  // Slate void elements (e.g. `br`, `hr`) cannot hold Slate's text children directly inside void HTML tags.
  // Wrap them in a Slate-attributed container with `contentEditable={false}`.
  if (isVoid && (HTML_VOID_TAGS.has(tagName) || !specContainsHole(spec))) {
    const innerVoidEl = HTML_VOID_TAGS.has(tagName)
      ? React.createElement(tagName, props)
      : compileDOMOutputSpecNode(spec, slateChildren, false, "void-inner");

    const wrapperTag = isInline ? "span" : "div";
    return React.createElement(
      wrapperTag,
      { ...rootAttributes, contentEditable: false, key },
      innerVoidEl,
      slateChildren,
    );
  }

  if (rootAttributes) {
    Object.assign(props, rootAttributes);
  }

  if (HTML_VOID_TAGS.has(tagName)) {
    return React.createElement(tagName, props);
  }

  const compiledChildren = specChildren.map((child, idx) =>
    compileDOMOutputSpecNode(child, slateChildren, true, `${tagName}-${idx}`),
  );

  return React.createElement(tagName, props, ...compiledChildren);
}

function compileDOMOutputSpecNode(
  node: any,
  slateChildren: React.ReactNode,
  markNonHoleChrome: boolean,
  key: string,
): React.ReactNode {
  if (node === 0) {
    return slateChildren;
  }
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (!Array.isArray(node)) {
    return null;
  }

  const tagName = normalizeTagName(String(node[0]));
  const hasAttrs = node.length > 1 && isPlainAttrObject(node[1]);
  const rawAttrs = hasAttrs ? (node[1] as Record<string, any>) : undefined;
  const specChildren = node.slice(hasAttrs ? 2 : 1);

  const props = htmlAttrsToReactProps(tagName, rawAttrs);
  props.key = key;

  // Decorative/interactive chrome siblings (like taskItem's <label><input .../></label>)
  // must be contentEditable={false} so Slate selection does not enter them.
  if (markNonHoleChrome && !specContainsHole(node as DOMOutputSpec) && props.contentEditable === undefined) {
    props.contentEditable = false;
  }

  if (HTML_VOID_TAGS.has(tagName)) {
    return React.createElement(tagName, props);
  }

  const compiledChildren = specChildren.map((child, idx) =>
    compileDOMOutputSpecNode(child, slateChildren, markNonHoleChrome, `${key}-${idx}`),
  );

  return React.createElement(tagName, props, ...compiledChildren);
}

/**
 * Resolves default attributes from a ProseMirror NodeType or MarkType and merges element/mark attrs.
 */
function resolveTypeAttrs(
  type: NodeType | MarkType,
  attrs?: Record<string, any>,
): Record<string, any> {
  const defaults = (type as unknown as { defaultAttrs?: Record<string, any> }).defaultAttrs ?? {};
  return attrs ? { ...defaults, ...attrs } : { ...defaults };
}

/**
 * Creates Slate `renderElement` and `renderLeaf` functions directly from a ProseMirror `Schema`,
 * preserving the exact DOM structure produced by ProseMirror / Tiptap `toDOM` specs.
 */
export function createSlateRenderersFromSchema(options: ProseMirrorSlateSchemaBridgeOptions) {
  const { schema, elementOverrides = {}, markOverrides = {} } = options;

  const renderElement = (props: RenderElementProps): React.ReactElement => {
    const element = props.element as unknown as ProseMirrorMappedElement;
    const nodeType = schema.nodes[element.type];

    const defaultRender = (): React.ReactElement => {
      if (!nodeType || !nodeType.spec.toDOM) {
        return React.createElement(
          nodeType?.isInline ? "span" : "div",
          props.attributes,
          props.children,
        );
      }

      const resolvedAttrs = resolveTypeAttrs(nodeType, element.attrs);
      // Construct a minimal ProseMirror Node-compatible shape for `spec.toDOM(node)`
      const pmNodeLike = {
        type: nodeType,
        attrs: resolvedAttrs,
        isText: false,
        isBlock: nodeType.isBlock,
        isInline: nodeType.isInline,
        isLeaf: nodeType.isLeaf,
        isAtom: nodeType.isAtom,
        textContent: "",
      } as any;

      const domSpec = nodeType.spec.toDOM(pmNodeLike);
      return compileDOMOutputSpecToReact(domSpec, {
        slateChildren: props.children,
        rootAttributes: props.attributes,
        isVoid: nodeType.isLeaf && nodeType.name !== "text",
        isInline: nodeType.isInline,
      });
    };

    const override = elementOverrides[element.type];
    return override ? override(props, defaultRender) : defaultRender();
  };

  const renderLeaf = (props: RenderLeafProps): React.ReactElement => {
    const leaf = props.leaf as unknown as ProseMirrorMappedText;
    let content: React.ReactNode = props.children;

    for (const [markName, markType] of Object.entries(schema.marks)) {
      const markValue = leaf[markName];
      if (!markValue) continue;

      const defaultMarkRender = (): React.ReactElement => {
        if (!markType.spec.toDOM) {
          return React.createElement(React.Fragment, null, content);
        }
        const attrs =
          typeof markValue === "object" && markValue !== null
            ? resolveTypeAttrs(markType, markValue)
            : resolveTypeAttrs(markType);

        const pmMarkLike = {
          type: markType,
          attrs,
        } as any;

        const domSpec = markType.spec.toDOM(pmMarkLike, true);
        return compileDOMOutputSpecToReact(domSpec, {
          slateChildren: content,
          isInline: true,
          key: markName,
        });
      };

      const override = markOverrides[markName];
      content = override
        ? override(content, markValue, props, defaultMarkRender)
        : defaultMarkRender();
    }

    return React.createElement("span", props.attributes, content);
  };

  return { renderElement, renderLeaf };
}

/**
 * Slate editor plugin that configures `isInline` and `isVoid` from a ProseMirror `Schema`.
 */
export function withProseMirrorSchema<T extends SlateEditor>(editor: T, schema: Schema): T {
  const { isInline, isVoid } = editor;

  editor.isInline = (element) => {
    const type = (element as unknown as ProseMirrorMappedElement).type;
    const nodeType = type ? schema.nodes[type] : undefined;
    return nodeType ? nodeType.isInline : isInline(element);
  };

  editor.isVoid = (element) => {
    const type = (element as unknown as ProseMirrorMappedElement).type;
    const nodeType = type ? schema.nodes[type] : undefined;
    if (nodeType) {
      return nodeType.isLeaf && nodeType.name !== "text";
    }
    return isVoid(element);
  };

  return editor;
}

/**
 * Default interactive element overrides for Tiptap/ProseMirror nodes that require
 * DOM event handlers (e.g. `taskItem` checkbox toggling).
 */
export function createDefaultElementOverrides(editor: SlateEditor): Record<string, ProseMirrorElementOverride> {
  return {
    taskItem: (props) => {
      const element = props.element as unknown as ProseMirrorMappedElement;
      const checked = Boolean(element.attrs?.checked);

      const handleCheckboxChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const path = ReactEditor.findPath(editor as unknown as ReactEditor, props.element);
        Transforms.setNodes(
          editor,
          { attrs: { ...(element.attrs ?? {}), checked: event.target.checked } } as any,
          { at: path },
        );
      };

      return React.createElement(
        "li",
        {
          ...props.attributes,
          "data-type": "taskItem",
          "data-checked": String(checked),
        },
        React.createElement(
          "label",
          { contentEditable: false },
          React.createElement("input", {
            type: "checkbox",
            checked,
            onChange: handleCheckboxChange,
          }),
          React.createElement("span"),
        ),
        React.createElement("div", null, props.children),
      );
    },
  };
}

/**
 * Converts a ProseMirror/Tiptap JSON document (or node array) into Slate `Descendant[]`.
 */
export function prosemirrorJSONToSlate(docOrNodes: any): Descendant[] {
  if (!docOrNodes) {
    return [{ type: "paragraph", children: [{ text: "" }] } as unknown as Descendant];
  }

  const nodes: any[] = Array.isArray(docOrNodes)
    ? docOrNodes
    : docOrNodes.type === "doc"
      ? (docOrNodes.content ?? [])
      : [docOrNodes];

  if (nodes.length === 0) {
    return [{ type: "paragraph", children: [{ text: "" }] } as unknown as Descendant];
  }

  return nodes.map(convertPMNodeToSlate);
}

function convertPMNodeToSlate(node: any): Descendant {
  if (node.type === "text") {
    const leaf: ProseMirrorMappedText = { text: node.text ?? "" };
    if (Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        if (!mark?.type) continue;
        leaf[mark.type] =
          mark.attrs && Object.keys(mark.attrs).length > 0 ? { ...mark.attrs } : true;
      }
    }
    return leaf as unknown as Descendant;
  }

  const children =
    Array.isArray(node.content) && node.content.length > 0
      ? node.content.map(convertPMNodeToSlate)
      : ([{ text: "" }] as Descendant[]);

  const element: ProseMirrorMappedElement = {
    type: node.type,
    ...(node.attrs && Object.keys(node.attrs).length > 0 ? { attrs: { ...node.attrs } } : {}),
    children,
  };

  return element as unknown as Descendant;
}

/**
 * Converts Slate `Descendant[]` back into a ProseMirror/Tiptap JSON `doc`.
 */
export function slateToProsemirrorJSON(nodes: Descendant[]): { type: "doc"; content: any[] } {
  return {
    type: "doc",
    content: nodes.map(convertSlateNodeToPM),
  };
}

function convertSlateNodeToPM(node: Descendant): any {
  if (SlateText.isText(node)) {
    const { text, ...rest } = node as unknown as ProseMirrorMappedText;
    const marks = Object.entries(rest)
      .filter(([, value]) => Boolean(value))
      .map(([type, value]) => ({
        type,
        ...(typeof value === "object" && value !== null ? { attrs: { ...value } } : {}),
      }));

    return {
      type: "text",
      text,
      ...(marks.length > 0 ? { marks } : {}),
    };
  }

  const el = node as unknown as ProseMirrorMappedElement;
  const content = (el.children ?? [])
    .map(convertSlateNodeToPM)
    // Filter out empty placeholder text nodes inside void elements if needed
    .filter((child) => !(child.type === "text" && child.text === "" && !child.marks));

  return {
    type: el.type,
    ...(el.attrs ? { attrs: { ...el.attrs } } : {}),
    ...(content.length > 0 ? { content } : {}),
  };
}

/**
 * Descriptor for mapping Tiptap Extension / ProseMirror Plugin capabilities onto Slate.
 * - ProseMirror plugins hook into `state.apply`, `props.handleKeyDown`, `props.decorations`, `appendTransaction`.
 * - Slate splits these across:
 *   1. Editor wrapper plugins (`withEditor`: overrides `insertText`, `deleteBackward`, `normalizeNode`, `apply`).
 *   2. React `<Editable>` event/render props (`onKeyDown`, `decorate`, `renderElement`, `renderLeaf`).
 */
export interface SlateExtensionBridge<TEditor extends SlateEditor = SlateEditor> {
  name: string;
  withEditor?: (editor: TEditor) => TEditor;
  onKeyDown?: (event: React.KeyboardEvent, editor: TEditor) => boolean | void;
  decorate?: (entry: [any, number[]], editor: TEditor) => any[];
}

export function composeSlateExtensions<TEditor extends SlateEditor>(
  editor: TEditor,
  bridges: SlateExtensionBridge<TEditor>[],
): TEditor {
  return bridges.reduce((acc, bridge) => (bridge.withEditor ? bridge.withEditor(acc) : acc), editor);
}

/**
 * Parses an HTML string through ProseMirror's `DOMParser.fromSchema(schema)` and converts
 * the resulting ProseMirror nodes into Slate `Descendant[]`.
 */
export function htmlToSlateNodes(html: string, schema: Schema): Descendant[] {
  if (typeof window === "undefined" || !html) {
    return prosemirrorJSONToSlate(null);
  }
  const dom = elementFromString(html);
  const pmDoc = PMDOMParser.fromSchema(schema).parse(dom);
  return prosemirrorJSONToSlate(pmDoc.toJSON());
}

/**
 * Serializes Slate `Descendant[]` to HTML using ProseMirror's `DOMSerializer.fromSchema(schema)`
 * so the output HTML matches `ProseMirrorAdapter.getHTML()` byte-for-byte.
 */
export function slateNodesToHTML(nodes: Descendant[], schema: Schema): string {
  if (typeof document === "undefined") return "";
  const pmJSON = slateToProsemirrorJSON(nodes);
  const pmDoc = schema.nodeFromJSON(pmJSON);
  return getHTMLFromFragment(pmDoc.content, schema);
}

function getNodeLinearSize(editor: SlateEditor, node: Descendant): number {
  if (SlateText.isText(node)) {
    return node.text.length;
  }
  if (SlateEditor.isVoid(editor, node)) {
    return 1;
  }
  let size = 2; // open + close tokens
  for (const child of node.children) {
    size += getNodeLinearSize(editor, child);
  }
  return size;
}

/**
 * Maps a Slate `Point` to a ProseMirror-compatible linear numeric offset.
 */
export function slatePointToPos(editor: SlateEditor, point: Point): number {
  let offset = 0;

  const walk = (nodes: Descendant[], currentPath: number[]): boolean => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const nextPath = [...currentPath, i];

      if (SlateText.isText(node)) {
        if (pathEquals(nextPath, point.path)) {
          offset += Math.min(point.offset, node.text.length);
          return true;
        }
        offset += node.text.length;
        continue;
      }

      if (SlateEditor.isVoid(editor, node)) {
        if (pathStartsWith(point.path, nextPath)) {
          return true;
        }
        offset += 1;
        continue;
      }

      offset += 1; // enter element
      if (pathEquals(nextPath, point.path)) {
        return true;
      }
      if (walk(node.children, nextPath)) {
        return true;
      }
      offset += 1; // exit element
    }
    return false;
  };

  walk(editor.children, []);
  return offset;
}

/**
 * Maps a ProseMirror-style linear numeric offset back to a valid Slate `Point`.
 */
export function posToSlatePoint(editor: SlateEditor, targetPos: number): Point {
  let offset = 0;
  let lastPoint: Point | null = null;

  const walk = (nodes: Descendant[], currentPath: number[]): Point | null => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const nextPath = [...currentPath, i];

      if (SlateText.isText(node)) {
        const start = offset;
        const end = start + node.text.length;
        lastPoint = { path: nextPath, offset: node.text.length };
        if (targetPos <= end) {
          return { path: nextPath, offset: Math.max(0, targetPos - start) };
        }
        offset = end;
        continue;
      }

      if (SlateEditor.isVoid(editor, node)) {
        const start = offset;
        const firstLeaf = SlateEditor.first(editor, nextPath)[1];
        lastPoint = { path: firstLeaf, offset: 0 };
        if (targetPos <= start + 1) {
          return { path: firstLeaf, offset: 0 };
        }
        offset += 1;
        continue;
      }

      offset += 1; // enter element
      if (targetPos < offset) {
        const firstLeaf = SlateEditor.first(editor, nextPath)[1];
        return { path: firstLeaf, offset: 0 };
      }
      const found = walk(node.children, nextPath);
      if (found) return found;
      offset += 1; // exit element
    }
    return null;
  };

  const resolved = walk(editor.children, []);
  if (resolved) return resolved;
  if (lastPoint) return lastPoint;
  return SlateEditor.start(editor, []);
}

/**
 * Finds a Slate node by object identity and returns its linear position (or `null` if absent).
 */
export function findSlateNodePos(editor: SlateEditor, targetNode: unknown): number | null {
  if (targetNode === null || targetNode === undefined) return null;
  let offset = 0;

  const walk = (nodes: Descendant[]): number | null => {
    for (const node of nodes) {
      if (node === targetNode) {
        return offset;
      }
      if (SlateText.isText(node)) {
        offset += node.text.length;
        continue;
      }
      if (SlateEditor.isVoid(editor, node)) {
        offset += 1;
        continue;
      }
      offset += 1;
      const found = walk(node.children);
      if (found !== null) return found;
      offset += 1;
    }
    return null;
  };

  return walk(editor.children);
}

/**
 * Finds the Slate node and Path at a given linear position.
 */
export function findSlateNodeAtPos(
  editor: SlateEditor,
  targetPos: number,
): { node: Descendant; path: Path } | null {
  let offset = 0;

  const walk = (nodes: Descendant[], currentPath: number[]): { node: Descendant; path: Path } | null => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const path = [...currentPath, i];
      const size = getNodeLinearSize(editor, node);
      if (targetPos >= offset && targetPos < offset + size) {
        if (SlateText.isText(node) || SlateEditor.isVoid(editor, node) || targetPos === offset) {
          return { node, path };
        }
        offset += 1;
        const inner = walk(node.children, path);
        return inner ?? { node, path };
      }
      offset += size;
    }
    return null;
  };

  return walk(editor.children, []);
}

/**
 * Creates a ProseMirror `ResolvedPos`-compatible shim for Slate selection anchors
 * so toolbar hooks calling `$anchor?.node(1)` work seamlessly across engines.
 */
export function createResolvedPosShim(editor: SlateEditor, point: Point) {
  const pos = slatePointToPos(editor, point);
  const maxDepth = Math.max(0, point.path.length - 1);
  const parentPath = point.path.slice(0, maxDepth);
  const parent = maxDepth > 0 && SlateNode.has(editor, parentPath)
    ? SlateNode.get(editor, parentPath)
    : { type: "doc", children: editor.children };

  return {
    pos,
    depth: maxDepth,
    parent,
    parentOffset: point.offset,
    node(depth?: number) {
      const targetDepth = depth === undefined ? maxDepth : depth < 0 ? maxDepth + depth : depth;
      if (targetDepth <= 0) {
        return { type: "doc", children: editor.children };
      }
      if (targetDepth > maxDepth) {
        return null;
      }
      const slicePath = point.path.slice(0, targetDepth);
      return SlateNode.has(editor, slicePath) ? SlateNode.get(editor, slicePath) : null;
    },
    marks() {
      const activeMarks = SlateEditor.marks(editor) as Record<string, any> | null;
      if (!activeMarks) return [];
      return Object.entries(activeMarks)
        .filter(([key, val]) => key !== "text" && Boolean(val))
        .map(([name, val]) => ({
          type: { name },
          attrs: typeof val === "object" && val !== null ? val : {},
        }));
    },
  };
}

/**
 * Checks if a Slate node type (and optional attrs) is active in the current selection.
 */
export function isSlateNodeActive(
  editor: SlateEditor,
  name: string | null,
  attributes: Record<string, any> = {},
): boolean {
  if (!editor.selection) return false;

  const entries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) => {
        if (SlateEditor.isEditor(n) || !SlateElement.isElement(n)) return false;
        if (!name) return SlateEditor.isBlock(editor, n);
        return (n as unknown as ProseMirrorMappedElement).type === name;
      },
    }),
  );

  if (entries.length === 0) return false;

  return entries.some(([node]) => {
    const el = node as unknown as ProseMirrorMappedElement;
    return objectIncludes(el.attrs ?? {}, attributes, { strict: false });
  });
}

/**
 * Checks if a Slate mark (and optional attrs) is active in the current selection.
 */
export function isSlateMarkActive(
  editor: SlateEditor,
  name: string | null,
  attributes: Record<string, any> = {},
): boolean {
  if (!editor.selection) return false;

  if (SlateRange.isCollapsed(editor.selection)) {
    const marks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
    if (!name) {
      return Object.entries(marks).some(
        ([key, val]) =>
          key !== "text" &&
          Boolean(val) &&
          objectIncludes(typeof val === "object" && val !== null ? val : {}, attributes, { strict: false }),
      );
    }
    const val = marks[name];
    if (!val) return false;
    const markAttrs = typeof val === "object" && val !== null ? val : {};
    return objectIncludes(markAttrs, attributes, { strict: false });
  }

  const textEntries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) => SlateText.isText(n),
    }),
  );

  if (textEntries.length === 0) return false;

  return textEntries.some(([node]) => {
    const leaf = node as unknown as ProseMirrorMappedText;
    if (!name) {
      return Object.entries(leaf).some(
        ([key, val]) =>
          key !== "text" &&
          Boolean(val) &&
          objectIncludes(typeof val === "object" && val !== null ? val : {}, attributes, { strict: false }),
      );
    }
    const val = leaf[name];
    if (!val) return false;
    const markAttrs = typeof val === "object" && val !== null ? val : {};
    return objectIncludes(markAttrs, attributes, { strict: false });
  });
}

/**
 * Checks whether a node or mark matching `name` and `attributes` is active in Slate,
 * mirroring `schema-model.util.ts#isActive`.
 */
export function isSlateActive(
  editor: SlateEditor,
  schema: Schema,
  name: string | null,
  attributes: Record<string, any> = {},
): boolean {
  if (!name) {
    return isSlateNodeActive(editor, null, attributes) || isSlateMarkActive(editor, null, attributes);
  }
  if (schema.nodes[name]) return isSlateNodeActive(editor, name, attributes);
  if (schema.marks[name]) return isSlateMarkActive(editor, name, attributes);
  return false;
}

/**
 * Reads active node attributes from the current Slate selection.
 */
export function getSlateSelectionNodeAttributes(
  editor: SlateEditor,
  typeName: string,
): Record<string, any> {
  if (!editor.selection) return {};
  const entries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) =>
        !SlateEditor.isEditor(n) &&
        SlateElement.isElement(n) &&
        (n as unknown as ProseMirrorMappedElement).type === typeName,
    }),
  );
  const last = entries[entries.length - 1];
  if (!last) return {};
  return { ...((last[0] as unknown as ProseMirrorMappedElement).attrs ?? {}) };
}

/**
 * Reads active mark attributes from the current Slate selection.
 */
export function getSlateSelectionMarkAttributes(
  editor: SlateEditor,
  markName: string,
): Record<string, any> {
  if (!editor.selection) return {};
  if (SlateRange.isCollapsed(editor.selection)) {
    const marks = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
    const val = marks[markName];
    return typeof val === "object" && val !== null ? { ...val } : {};
  }

  for (const [node] of SlateEditor.nodes(editor, {
    at: editor.selection,
    match: (n) => SlateText.isText(n) && Boolean((n as unknown as ProseMirrorMappedText)[markName]),
  })) {
    const val = (node as unknown as ProseMirrorMappedText)[markName];
    return typeof val === "object" && val !== null ? { ...val } : {};
  }
  return {};
}

/**
 * Checks whether a ProseMirror mark type can be applied at the current Slate selection,
 * honoring schema `allowsMarkType` and mark `excludes` rules.
 */
export function canSlateSetMark(editor: SlateEditor, schema: Schema, markName: string): boolean {
  const markType = schema.marks[markName];
  if (!markType || !editor.selection) return false;

  const blockEntries = Array.from(
    SlateEditor.nodes(editor, {
      at: editor.selection,
      match: (n) => !SlateEditor.isEditor(n) && SlateElement.isElement(n) && SlateEditor.isBlock(editor, n),
      mode: "lowest",
    }),
  );

  if (blockEntries.length === 0) return false;

  const currentMarksObj = (SlateEditor.marks(editor) ?? {}) as Record<string, any>;
  const activeMarkNames = Object.keys(currentMarksObj).filter(
    (k) => k !== "text" && Boolean(currentMarksObj[k]),
  );

  return blockEntries.some(([block]) => {
    const blockType = schema.nodes[(block as unknown as ProseMirrorMappedElement).type];
    if (blockType && !blockType.allowsMarkType(markType)) return false;

    return activeMarkNames.every((existingName) => {
      if (existingName === markName) return true;
      const existingMarkType = schema.marks[existingName];
      return !existingMarkType || !existingMarkType.excludes(markType);
    });
  });
}

function pathEquals(a: Path, b: Path): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pathStartsWith(path: Path, prefix: Path): boolean {
  if (path.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
}
