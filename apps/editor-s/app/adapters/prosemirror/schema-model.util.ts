import { objectIncludes } from "@/libs/objecttype.utils"
import type { Predicate } from "@/libs/type.utils"
import { type MarkType, type Mark, type Node, type Schema, type NodeType, Fragment, DOMSerializer, ResolvedPos } from "prosemirror-model"
import { EditorState } from "prosemirror-state"

// MODEL
/**
 * Checks whether a node or fragment is a fragment. Looks for a missing `type` field,
 * because `instanceof` fails when prosemirror-model is loaded twice.
 * @param nodeOrFragment A ProseMirror node or fragment
 * @returns True for a fragment, false for a node
 * @example ```js
 * isFragment(editor.state.doc.content)
 * ```
 */
export function isFragment(nodeOrFragment: Node | Fragment): nodeOrFragment is Fragment { return !('type' in nodeOrFragment) }

// ----- NODE-MARK ATTRIBUTIONS
type Range<T> = {
  object: T
  from: number
  to: number
}

export function getHTMLFromFragment(fragment: Fragment, schema: Schema): string {
  const documentFragment = DOMSerializer.fromSchema(schema).serializeFragment(fragment)

  const temporaryDocument = document.implementation.createHTMLDocument()
  const container = temporaryDocument.createElement('div')

  container.appendChild(documentFragment)

  return container.innerHTML
}

export function getSelectionNodeTypeAttributes(editorState: EditorState | null, typeName: string | any) {
  if (!editorState) return {}
  const type = typeof typeName === "string" ? editorState.schema.marks[typeName] : typeName
  if (!type) throw Error(`There is no node type named '${typeName}'. Maybe you forgot to add the extension?`)
  const { from, to } = editorState.selection
  const nodes: Node[] = []
  editorState.doc.nodesBetween(from, to, (n: Node) => {
    nodes.push(n)
  })
  const node = nodes.reverse().find((nodeItem) => nodeItem.type.name === type.name)
  return node ? { ...node.attrs } : {}
}

export function getSelectionMarkAttributes(editorState: EditorState | null, markName: string | any) {
  if (!editorState) return {}
  const type = typeof markName === "string" ? editorState.schema.marks[markName] : markName
  if (!type) throw Error(`There is no mark type named '${markName}'. Maybe you forgot to add the extension?`)
  const { from, to, empty } = editorState.selection
  const marks = []

  if (empty) {
    if (editorState.storedMarks) marks.push(...editorState.storedMarks)
    marks.push(...editorState.selection.$head.marks())
  } else {
    editorState.doc.nodesBetween(from, to, (node) => {
      marks.push(...node.marks)
    })
  }
  const mark = marks.find((markItem) => markItem.type.name === type.name)
  return mark ? { ...mark.attrs } : {}
}

// Most of the function from tiptap :)
export function isActive(
  state: EditorState,
  name: string | null,
  attributes: Record<string, any> = {},
): boolean {
  if (!name) return isNodeActive(state, null, attributes) || isMarkActive(state, null, attributes)
  const schemaType = getSchemaTypeNameByName(name, state.schema)
  if (schemaType === 'node') return isNodeActive(state, name, attributes)
  if (schemaType === 'mark') return isMarkActive(state, name, attributes)
  return false
}

export function getSchemaTypeNameByName(name: string, schema: Schema): 'node' | 'mark' | null {
  if (schema.nodes[name]) { return 'node' }
  if (schema.marks[name]) { return 'mark' }
  return null
}

function isMarkActive(
  state: EditorState,
  typeOrName: MarkType | string | null,
  attributes: Record<string, any> = {},
): boolean {
  const { empty, ranges } = state.selection
  const type = typeOrName ? getMarkType(typeOrName, state.schema) : null

  if (empty) {
    return !!(state.storedMarks || state.selection.$from.marks())
      .filter(mark => !type ? true : type.name === mark.type.name)
      .find(mark => objectIncludes(mark.attrs, attributes, { strict: false }))
  }

  let selectionRange = 0
  const markRanges: Range<Mark>[] = []

  ranges.forEach(({ $from, $to }) => {
    const from = $from.pos
    const to = $to.pos

    state.doc.nodesBetween(from, to, (node, pos) => {
      // ignore selected text inside nodes whose schema disallows this mark type
      if (type && node.inlineContent && !node.type.allowsMarkType(type)) return false
      if (!node.isText && !node.marks.length) return

      const relativeFrom = Math.max(from, pos)
      const relativeTo = Math.min(to, pos + node.nodeSize)
      const range = relativeTo - relativeFrom

      selectionRange += range

      markRanges.push(
        ...node.marks.map(mark => ({
          object: mark,
          from: relativeFrom,
          to: relativeTo,
        })),
      )
    })
  })

  if (selectionRange === 0) return false

  // calculate range of matched mark
  const matchedRange = markRanges
    .filter(markRange => !type ? true : type.name === markRange.object.type.name)
    .filter(markRange => objectIncludes(markRange.object.attrs, attributes, { strict: false }))
    .reduce((sum, markRange) => sum + markRange.to - markRange.from, 0)

  // calculate range of marks that excludes the searched mark
  // for example `code` doesn’t allow any other marks
  const excludedRange = markRanges
    .filter(markRange => !type ? true : markRange.object.type !== type && markRange.object.type.excludes(type))
    .reduce((sum, markRange) => sum + markRange.to - markRange.from, 0)

  // we only include the result of `excludedRange`
  // if there is a match at all
  const range = matchedRange > 0 ? matchedRange + excludedRange : matchedRange

  return range >= selectionRange
}

export function isNodeActive(
  state: EditorState,
  typeOrName: NodeType | string | null,
  attributes: Record<string, any> = {},
): boolean {
  const { from, to, empty } = state.selection
  const type = typeOrName ? getNodeType(typeOrName, state.schema) : null
  const nodeRanges: Range<Node>[] = []

  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isText) return

    const relativeFrom = Math.max(from, pos)
    const relativeTo = Math.min(to, pos + node.nodeSize)

    nodeRanges.push({
      object: node,
      from: relativeFrom,
      to: relativeTo,
    })
  })

  const selectionRange = to - from
  const matchedNodeRanges = nodeRanges
    .filter(nodeRange => !type ? true : type.name === nodeRange.object.type.name)
    .filter(nodeRange => objectIncludes(nodeRange.object.attrs, attributes, { strict: false }))

  if (empty) return !!matchedNodeRanges.length

  const range = matchedNodeRanges.reduce((sum, nodeRange) => sum + nodeRange.to - nodeRange.from, 0)

  return range >= selectionRange
}

export function getMarkType(nameOrType: string | MarkType, schema: Schema): MarkType {
  if (typeof nameOrType === 'string') {
    if (!schema.marks[nameOrType]) throw Error(`There is no mark type named '${nameOrType}'. Maybe you forgot to add the schema?`,)
    return schema.marks[nameOrType]
  }
  return nameOrType
}

export function getNodeType(nameOrType: string | NodeType, schema: Schema): NodeType {
  if (typeof nameOrType === 'string') {
    if (!schema.nodes[nameOrType]) { throw Error(`There is no node type named '${nameOrType}'. Maybe you forgot to add the schema?`,) }
    return schema.nodes[nameOrType]
  }

  return nameOrType
}

/**
 * Get node or mark attributes by type or name on the current editor state
 * @param state The current editor state
 * @param typeOrName The node or mark type or name
 * @returns The attributes of the node or mark or an empty object
 */
export function getAttributes(
  state: EditorState,
  typeOrName: string | NodeType | MarkType,
): Record<string, any> {
  const schemaType = getSchemaTypeNameByName(
    typeof typeOrName === 'string' ? typeOrName : typeOrName.name,
    state.schema,
  )

  if (schemaType === 'node') {
    return getNodeAttributes(state, typeOrName as NodeType)
  }

  if (schemaType === 'mark') {
    return getMarkAttributes(state, typeOrName as MarkType)
  }

  return {}
}

export function getNodeAttributes(
  state: EditorState,
  typeOrName: string | NodeType,
): Record<string, any> {
  const type = getNodeType(typeOrName, state.schema)
  const { from, to } = state.selection
  const nodes: Node[] = []

  state.doc.nodesBetween(from, to, node => {
    nodes.push(node)
  })

  const node = nodes.reverse().find(nodeItem => nodeItem.type.name === type.name)

  if (!node) {
    return {}
  }

  return { ...node.attrs }
}

export function getMarkAttributes(state: EditorState, typeOrName: string | MarkType): Record<string, any> {
  const type = getMarkType(typeOrName, state.schema)
  const { from, to, empty } = state.selection
  const marks: Mark[] = []

  // storedMark is a set of marks to apply to the next input, when active the mark feat
  if (empty) {
    if (state.storedMarks) marks.push(...state.storedMarks)
    marks.push(...state.selection.$head.marks())
  } else {
    state.doc.nodesBetween(from, to, node => { marks.push(...node.marks) })
  }

  const mark = marks.find(markItem => markItem.type.name === type.name)
  if (!mark) return {}
  return { ...mark.attrs }
}

export function findMarkType(marks: Mark[], type: MarkType, attributes: Record<string, any> = {}): Mark | undefined {
  return marks.find(markItem =>
    markItem.type === type && objectIncludes(markItem.attrs, attributes)
  )
}

export function isMarkTypeExist(marks: Mark[], type: MarkType, attributes: Record<string, any> = {}): boolean {
  return !!findMarkType(marks, type, attributes)
}

export function getMarkRange($pos: ResolvedPos, type: MarkType, attributes?: Record<string, any>): Range<any> | undefined {
  if (!$pos || !type) return undefined
  let { node: startNode, index: startNodeTreeIdx, offset: offsetFromParentNode } = $pos.parent.childAfter($pos.parentOffset)

  // If the cursor is at the start of a text node that does not have the mark, look backward
  if (!startNode || !startNode.marks.find(item => item.type === type)) {
    let { node, index, offset } = $pos.parent.childBefore($pos.parentOffset)
    startNode = node, startNodeTreeIdx = index, offsetFromParentNode = offset
  }

  if (!startNode) return undefined
  // Get first mark attrib as default if the input attrib is empty
  if (!attributes) {
    const firstMark = startNode.marks.find(item => item.type === type)
    if (firstMark) attributes = firstMark.attrs
  }

  const mark = findMarkType([...startNode.marks], type, attributes)
  if (!mark) return undefined

  let startTreeIdx = startNodeTreeIdx, endTreeIdx = startTreeIdx + 1
  let startPos = $pos.start() + offsetFromParentNode, endPos = startPos + startNode.nodeSize

  while (startTreeIdx > 0 && isMarkTypeExist([...$pos.parent.child(startNodeTreeIdx - 1).marks], type, attributes)) {
    startPos -= $pos.parent.child(startTreeIdx - 1).nodeSize
    startTreeIdx -= 1;
  }

  while (endTreeIdx < $pos.parent.childCount && isMarkTypeExist([...$pos.parent.child(endTreeIdx).marks], type, attributes)) {
    endPos += $pos.parent.child(endTreeIdx).nodeSize
    endTreeIdx += 1;
  }

  return { object: null, from: startPos, to: endPos }
}

type SimpleNodeResolvedPosition = {
  pos: number
  start: number
  depth: number
  node: Node
}

export function findTheClosestParentNode($pos: ResolvedPos, predicateFnc: Predicate<{ node: Node }>): SimpleNodeResolvedPosition | undefined {
  for (let i = $pos.depth; i > 0; i -= 1) {
    const node = $pos.node(i)
    if (predicateFnc({ node })) {
      return {
        pos: i > 0 ? $pos.before(i) : 0,
        start: $pos.start(i),
        depth: i,
        node,
      }
    }
  }
  return undefined
}

export interface ListConversionContext {
  listType: NodeType
  itemType: NodeType
  isListNode: (node: Node) => boolean
}

export interface ListItemConversionState {
  items: Node[]
  pendingContent: Node[]
}


export type ConvertListItems = (
  sourceList: Node,
  context: ListConversionContext,
) => Node[] | null


/** Recursively converts all items in a source list to the target list schema. */
export function convertListItems(
  sourceList: Node,
  context: ListConversionContext,
): Node[] | null {
  const convertedItems: Node[] = []
  for (let index = 0; index < sourceList.childCount; index += 1) {
    const items = convertListItem(sourceList.child(index), context, convertListItems)
    if (!items) return null
    convertedItems.push(...items)
  }
  return convertedItems
}

/** Converts one source list item into one or more target list items. */
export function convertListItem(
  sourceItem: Node,
  context: ListConversionContext,
  convertListItems: ConvertListItems,
): Node[] | null {
  const state: ListItemConversionState = { items: [], pendingContent: [] }

  for (let index = 0; index < sourceItem.childCount; index += 1) {
    const child = sourceItem.child(index)
    const appended = context.isListNode(child)
      ? appendNestedList(child, state, context, convertListItems)
      : appendContentNode(child, state, context.itemType)

    if (!appended) {
      return null
    }
  }

  return flushPendingContent(state, context.itemType) ? state.items : null
}


/** Preserves a nested list when supported or flattens its converted items. */
export function appendNestedList(
  sourceList: Node,
  state: ListItemConversionState,
  context: ListConversionContext,
  convertListItems: ConvertListItems,
): boolean {
  const nestedItems = convertListItems(sourceList, context)
  if (!nestedItems) return false
  const nestedList = createNode(context.listType, Fragment.from(nestedItems), sourceList.attrs)
  if (!nestedList) return false

  if (context.itemType.validContent(Fragment.from([...state.pendingContent, nestedList]))) { state.pendingContent.push(nestedList); return true }
  if (!flushPendingContent(state, context.itemType)) return false
  state.items.push(...nestedItems)

  return true
}

/** Appends a content node to the current item or starts a new item when needed. */
export function appendContentNode(
  node: Node,
  state: ListItemConversionState,
  itemType: NodeType,
): boolean {
  if (itemType.validContent(Fragment.from([...state.pendingContent, node]))) { state.pendingContent.push(node); return true }
  if (!flushPendingContent(state, itemType) || !itemType.validContent(Fragment.from(node))) return false
  state.pendingContent.push(node)
  return true
}


/** Converts and appends the content accumulated for the current list item. */
export function flushPendingContent(state: ListItemConversionState, itemType: NodeType): boolean {
  if (state.pendingContent.length === 0) return true
  const item = createNode(itemType, Fragment.from(state.pendingContent))
  if (!item) return false
  state.items.push(item)
  state.pendingContent = []
  return true
}

/** Creates a node when its content and required attributes are valid. */
export function createNode(type: NodeType, content: Fragment, attrs?: Record<string, any> | null,): Node | null {
  if (!type.validContent(content)) return null
  try {
    return type.create(attrs, content)
  } catch {
    return null
  }
}


/** Finds a descendant node's position relative to its root node. */
export function findNodePosition(root: Node, target: Node): number | null {
  let targetPos: number | null = null
  root.descendants((node, pos) => {
    if (node !== target) return true
    targetPos = pos
    return false
  })
  return targetPos
}
