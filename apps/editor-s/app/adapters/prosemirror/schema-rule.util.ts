import { canJoin, canSplit, liftTarget, ReplaceAroundStep } from "prosemirror-transform"
import { ContentMatch, Fragment, NodeRange, NodeType, Slice, type MarkType, type ResolvedPos } from "prosemirror-model"
import { TextSelection, type EditorState, type Transaction } from "prosemirror-state"
import { callOrReturn, getDefaultExtensions, getExtensionField, splitExtensions, type NodeConfig, type Extensions as TiptapExtensions } from "../_tiptaps"
import { findTheClosestParentNode } from "./schema-model.util"

export function canSetMark(state: EditorState, newMarkType: MarkType) {
  const { selection } = state.tr
  let cursor: ResolvedPos | null = null

  if (selection instanceof TextSelection) {
    cursor = selection.$cursor
  }

  if (cursor) {
    const currentMarks = state.storedMarks ?? cursor.marks()
    const parentAllowsMarkType = cursor.parent.type.allowsMarkType(newMarkType)

    // There can be no current marks that exclude the new mark, and the parent must allow this mark type
    return (
      parentAllowsMarkType &&
      (!!newMarkType.isInSet(currentMarks) ||
        !currentMarks.some(mark => mark.type.excludes(newMarkType)))
    )
  }

  const { ranges } = selection

  return ranges.some(({ $from, $to }) => {
    let someNodeSupportsMark =
      $from.depth === 0
        ? state.doc.inlineContent && state.doc.type.allowsMarkType(newMarkType)
        : false

    state.doc.nodesBetween($from.pos, $to.pos, (node, _pos, parent) => {
      // If we already found a mark that we can enable, return false to bypass the remaining search
      if (someNodeSupportsMark) {
        return false
      }

      if (node.isInline) {
        const parentAllowsMarkType = !parent || parent.type.allowsMarkType(newMarkType)
        const currentMarksAllowMarkType =
          !!newMarkType.isInSet(node.marks) ||
          !node.marks.some(otherMark => otherMark.type.excludes(newMarkType))

        someNodeSupportsMark = parentAllowsMarkType && currentMarksAllowMarkType
      }
      return !someNodeSupportsMark
    })

    return someNodeSupportsMark
  })
}

export function isItem(itemType: NodeType | readonly NodeType[], type: NodeType) {
  return itemType instanceof NodeType ? type == itemType : itemType.indexOf(type) > -1;
}

export type TransactionCommand = { status: boolean, transaction: Transaction }

export function liftToOuterList(tr: Transaction, range: NodeRange): TransactionCommand {
  let end = range.end, endOfList = range.$to.end(range.depth);
  let itemType = range.parent.child(range.endIndex - 1).type;
  if (end < endOfList) {
    // There are siblings after the lifted items, which must become
    // children of the last item
    tr.step(new ReplaceAroundStep(end - 1, endOfList, end, endOfList, new Slice(Fragment.from(itemType.create(null, range.parent.copy())), 1, 0), 1, true));
    range = new NodeRange(tr.doc.resolve(range.$from.pos), tr.doc.resolve(endOfList), range.depth);
  }
  const target = liftTarget(range);
  let $after = tr.doc.resolve(tr.mapping.map(end, -1) - 1);
  if (!target)
    return { status: false, transaction: tr };
  tr.lift(range, target);
  if (canJoin(tr.doc, $after.pos) && $after.nodeBefore?.type == $after.nodeAfter?.type)
    tr.join($after.pos);
  // dispatch(tr.scrollIntoView());
  tr.scrollIntoView()
  return { status: true, transaction: tr };
}
export function liftOutOfList(tr: Transaction, range: NodeRange): TransactionCommand {
  let list = range.parent;
  // Merge the list items into a single big item
  for (let pos = range.end, i = range.endIndex - 1, e = range.startIndex; i > e; i--) {
    pos -= list.child(i).nodeSize;
    tr.delete(pos - 1, pos + 1);
  }
  let $start = tr.doc.resolve(range.start), item = $start.nodeAfter;
  if (!item) return { status: false, transaction: tr }
  if (tr.mapping.map(range.end) != range.start + ($start.nodeAfter?.nodeSize ?? 0)) return { status: false, transaction: tr }

  let atStart = range.startIndex == 0, atEnd = range.endIndex == list.childCount;
  let parent = $start.node(-1), indexBefore = $start.index(-1);
  if (!parent.canReplace(indexBefore + (atStart ? 0 : 1), indexBefore + 1, item.content.append(atEnd ? Fragment.empty : Fragment.from(list))))
    return { status: false, transaction: tr };

  let start = $start.pos, end = start + item.nodeSize;
  // Strip off the surrounding list. At the sides where we're not at
  // the end of the list, the existing list is closed. At sides where
  // this is the end, it is overwritten to its end.
  tr.step(new ReplaceAroundStep(start - (atStart ? 1 : 0), end + (atEnd ? 1 : 0), start + 1, end - 1, new Slice((atStart ? Fragment.empty : Fragment.from(list.copy(Fragment.empty)))
    .append(atEnd ? Fragment.empty : Fragment.from(list.copy(Fragment.empty))), atStart ? 0 : 1, atEnd ? 0 : 1), atStart ? 0 : 1));
  // dispatch(tr.scrollIntoView());
  // dispatch();
  tr.scrollIntoView()
  return { status: true, transaction: tr };
}

export type NodesWrapper = {
  type: NodeType;
  attrs: Record<string, any> | null;
}[]
export function findWrapping(range: NodeRange, nodeType: NodeType, attrs: Record<string, any> | null = null, innerRange = range): NodesWrapper | null {
  let around = findWrappingOutside(range, nodeType);
  let inner = around && findWrappingInside(innerRange, nodeType);
  if (!inner || !around) return null;

  return around.map(withAttrs).concat({ type: nodeType, attrs }).concat(inner.map(withAttrs));
}

export function withAttrs(type: NodeType): { type: NodeType, attrs: Record<string, any> | null } { return { type, attrs: null }; }

export function findWrappingOutside(range: NodeRange, type: NodeType) {
  let { parent, startIndex, endIndex } = range;
  let around = parent.contentMatchAt(startIndex).findWrapping(type);
  if (!around) return null;

  let outer = around.length ? around[0] : type;
  return parent.canReplaceWith(startIndex, endIndex, outer) ? around : null;
}

export function findWrappingInside(range: NodeRange, type: NodeType) {
  let { parent, startIndex, endIndex } = range;
  let inner = parent.child(startIndex);
  let inside = type.contentMatch.findWrapping(inner.type);

  if (!inside) return null;
  let lastType = inside.length ? inside[inside.length - 1] : type;
  let innerMatch: ContentMatch | null = lastType.contentMatch;

  for (let i = startIndex; innerMatch && i < endIndex; i++)
    innerMatch = innerMatch.matchType(parent.child(i).type);

  if (!innerMatch || !innerMatch.validEnd)
    return null;
  return inside;
}

export function isList(nodeTypeName: string, tiptapLegacyExtenstion: TiptapExtensions = getDefaultExtensions()) {
  const validExtension = splitExtensions(tiptapLegacyExtenstion).nodeExtensions.find(n => n.name === nodeTypeName)
  if (!validExtension) return false

  const context = {
    name: validExtension.name,
    options: validExtension.options,
    storage: validExtension.storage,
  }
  const group = callOrReturn(getExtensionField<NodeConfig['group']>(validExtension, 'group', context))

  if (typeof group !== 'string') {
    return false
  }

  return group.split(' ').includes('list')
}

export function wrapRangeInList(tr: Transaction, range: NodeRange, listType: NodeType, attrs?: Record<string, any>) {
  let doJoin = false, outerRange = range, doc = range.$from.doc;
  // This is at the top of an existing list item
  if (range.depth >= 2 && range.$from.node(range.depth - 1).type.compatibleContent(listType) && range.startIndex == 0) {
    // Don't do anything if this is the top of the list
    if (range.$from.index(range.depth - 1) == 0)
      return false;
    let $insert = doc.resolve(range.start - 2);
    outerRange = new NodeRange($insert, $insert, range.depth);
    if (range.endIndex < range.parent.childCount)
      range = new NodeRange(range.$from, doc.resolve(range.$to.end(range.depth)), range.depth);
    doJoin = true;
  }
  let wrap = findWrapping(outerRange, listType, attrs, range);
  if (!wrap)
    return false;
  if (tr)
    doWrapInList(tr, range, wrap, doJoin, listType);
  return true;
}

export function doWrapInList(tr: Transaction, range: NodeRange, wrappers: NodesWrapper, joinBefore: boolean, listType: NodeType) {
  let content = Fragment.empty;
  for (let i = wrappers.length - 1; i >= 0; i--)
    content = Fragment.from(wrappers[i].type.create(wrappers[i].attrs, content));
  tr.step(new ReplaceAroundStep(range.start - (joinBefore ? 2 : 0), range.end, range.start, range.end, new Slice(content, 0, 0), wrappers.length, true));
  let found = 0;
  for (let i = 0; i < wrappers.length; i++)
    if (wrappers[i].type == listType)
      found = i + 1;
  let splitDepth = wrappers.length - found;
  let splitPos = range.start + wrappers.length - (joinBefore ? 2 : 0), parent = range.parent;
  for (let i = range.startIndex, e = range.endIndex, first = true; i < e; i++, first = false) {
    if (!first && splitDepth && canSplit(tr.doc, splitPos, splitDepth)) {
      tr.split(splitPos, splitDepth);
      splitPos += 2 * splitDepth;
    }
    splitPos += parent.child(i).nodeSize;
  }
  return tr;
}

export function joinListBackwards(tr: Transaction, listType: NodeType): TransactionCommand {
  const list = findTheClosestParentNode(tr.selection.$from, ({ node }) => node.type === listType)

  if (!list) return { transaction: tr, status: true }

  const before = tr.doc.resolve(Math.max(0, list.pos - 1)).before(list.depth)
  if (before === undefined) return { transaction: tr, status: true }


  const nodeBefore = tr.doc.nodeAt(before)
  const canJoinBackwards = list.node.type === nodeBefore?.type && canJoin(tr.doc, list.pos)
  if (!canJoinBackwards) return { transaction: tr, status: true }

  // Don't join if the type attributes are incompatible
  // (e.g. a default-type list should not merge with a type="a" list)
  if (!areListTypesCompatible(list.node.attrs.type, nodeBefore?.attrs.type)) return { transaction: tr, status: true }

  tr.join(list.pos)
  return { transaction: tr, status: true }
}

export function joinListForwards(tr: Transaction, listType: NodeType): TransactionCommand {
  const list = findTheClosestParentNode(tr.selection.$from, ({ node }) => node.type === listType)

  if (!list) return { transaction: tr, status: true }

  const after = tr.doc.resolve(list.start).after(list.depth)
  if (after === undefined) return { transaction: tr, status: true }


  const nodeAfter = tr.doc.nodeAt(after)
  const canJoinForwards = list.node.type === nodeAfter?.type && canJoin(tr.doc, after)
  if (!canJoinForwards) return { transaction: tr, status: true }

  // Don't join if the type attributes are incompatible
  if (!areListTypesCompatible(list.node.attrs.type, nodeAfter?.attrs.type)) return { transaction: tr, status: true }

  tr.join(after)
  return { transaction: tr, status: true }
}

/**
 * Check if two list type attributes are compatible for joining.
 * Lists can only join when they have the same type (both default, or both the same non-default type).
 */
function areListTypesCompatible(
  typeA: string | null | undefined,
  typeB: string | null | undefined,
): boolean {
  return normalizeListType(typeA) === normalizeListType(typeB)
}

/**
 * Normalise a list type attribute for comparison.
 * Treats null, undefined, and "1" as equivalent (the default numeric type).
 */
function normalizeListType(type: string | null | undefined): string | null {
  return !type || type === '1' ? null : type
}