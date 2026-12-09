import type { BaseEditor, Descendant } from "slate";
import type { HistoryEditor } from "slate-history";
import type { ReactEditor } from "slate-react";
import type { TextAlign } from "../richtext-transaction";

export interface SlateLinkData {
  href: string;
  target?: string | null;
  rel?: string | null;
  class?: string | null;
}

export interface SlateCustomText {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  superscript?: boolean;
  subscript?: boolean;
  highlight?: string;
  link?: SlateLinkData;
}

export interface ParagraphElement {
  type: "paragraph";
  align?: TextAlign;
  children: Descendant[];
}

export interface HeadingElement {
  type: "heading";
  level: 1 | 2 | 3 | 4 | 5 | 6;
  align?: TextAlign;
  children: Descendant[];
}

export interface BlockquoteElement {
  type: "blockquote";
  children: Descendant[];
}

export interface CodeBlockElement {
  type: "code-block";
  language?: string | null;
  children: Descendant[];
}

export interface BulletedListElement {
  type: "bulleted-list";
  children: Descendant[];
}

export interface NumberedListElement {
  type: "numbered-list";
  children: Descendant[];
}

export interface TaskListElement {
  type: "task-list";
  children: Descendant[];
}

export interface ListItemElement {
  type: "list-item";
  children: Descendant[];
}

export interface TaskItemElement {
  type: "task-item";
  checked: boolean;
  children: Descendant[];
}

export type SlateCustomElement =
  | ParagraphElement
  | HeadingElement
  | BlockquoteElement
  | CodeBlockElement
  | BulletedListElement
  | NumberedListElement
  | TaskListElement
  | ListItemElement
  | TaskItemElement;

export type SlateElementType = SlateCustomElement["type"];

export type SlateMarkKey = keyof Omit<SlateCustomText, "text">;

export type SlateCustomEditor = BaseEditor & ReactEditor & HistoryEditor;

declare module "slate" {
  interface CustomTypes {
    Editor: SlateCustomEditor;
    Element: SlateCustomElement;
    Text: SlateCustomText;
  }
}

export const SLATE_LIST_TYPES = new Set<SlateElementType>([
  "bulleted-list",
  "numbered-list",
  "task-list",
]);

export const SLATE_LIST_ITEM_TYPES = new Set<SlateElementType>([
  "list-item",
  "task-item",
]);

export const SLATE_ALIGNABLE_TYPES = new Set<SlateElementType>([
  "paragraph",
  "heading",
]);

export const SLATE_SUPPORTED_MARKS = new Set<string>([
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

export const SLATE_SUPPORTED_NODES = new Set<string>([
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

export const SLATE_SUPPORTED_EXTENSIONS = new Set<string>([
  "textAlign",
  "history",
  ...SLATE_SUPPORTED_NODES,
  ...SLATE_SUPPORTED_MARKS,
]);

/**
 * Maps UI adapter node names (used by the shared RichTextAdapter contract)
 * to Slate's own native element `type` names.
 */
export function toSlateElementType(adapterNodeName: string): SlateElementType | null {
  switch (adapterNodeName) {
    case "paragraph":
      return "paragraph";
    case "heading":
      return "heading";
    case "blockquote":
      return "blockquote";
    case "codeBlock":
    case "code-block":
      return "code-block";
    case "bulletList":
    case "bulleted-list":
      return "bulleted-list";
    case "orderedList":
    case "numbered-list":
      return "numbered-list";
    case "taskList":
    case "task-list":
      return "task-list";
    case "listItem":
    case "list-item":
      return "list-item";
    case "taskItem":
    case "task-item":
      return "task-item";
    default:
      return null;
  }
}

export function createEmptyParagraph(align?: TextAlign): ParagraphElement {
  return align
    ? { type: "paragraph", align, children: [{ text: "" }] }
    : { type: "paragraph", children: [{ text: "" }] };
}
