import type { Content, LinkMarkAttributes, RichTextTransaction, TextAlign } from "@/adapters/richtext-transaction";
import { liftTarget } from "prosemirror-transform";
import type { EditorState, SelectionRange, Transaction } from "prosemirror-state";
import { TextSelection, Selection, NodeSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { Fragment, Mark, MarkType, NodeType, ResolvedPos, type Node } from "prosemirror-model";
import { isiOS, isSafari, isAndroid } from "@/libs/device.utils"
import { minMax } from "@/libs/math.util";
import { createNodeFromContent, isProseMirrorContent } from "./document.util";
import { convertListItems, findNodePosition, findTheClosestParentNode, getMarkAttributes, getMarkRange, getMarkType, getNodeType, getSchemaTypeNameByName, isActive, isFragment, isNodeActive } from "./schema-model.util";
import { findWrapping, isItem, isList, joinListBackwards, joinListForwards, liftOutOfList, liftToOuterList, wrapRangeInList, type TransactionCommand } from "./schema-rule.util";
import { isAllowedUri } from "@/libs/components.utils";
import { getSplittableMarks } from "../_tiptaps";

export class ProseMirrorTransaction implements RichTextTransaction {
  private transaction: Transaction
  private dispatch: ((tr: Transaction) => void) | undefined = undefined

  constructor(private editorView: EditorView, dispatch: boolean = false) { this.transaction = editorView.state.tr; this.dispatch = dispatch ? this.editorView.dispatch : undefined }

  get currentTransaction() { return this.transaction }

  focus(position?: number | boolean) {
    const delayedFocus = () => {
      // focus within `requestAnimationFrame` breaks focus on iOS and Android so we have to call this
      if (isiOS() || isAndroid()) (this.editorView.dom as HTMLElement).focus()

      // Safari requires preventScroll to avoid the browser scrolling to the top of the editor when focus is called before the selection is set.
      // We exclude iOS and Android since they are already handled above.
      // see: https://github.com/ueberdosis/tiptap/issues/7318
      if (isSafari() && !isiOS() && !isAndroid())
        (this.editorView.dom as HTMLElement).focus({ preventScroll: true })

      // For React we have to focus asynchronously. Otherwise wild things happen.
      // see: https://github.com/ueberdosis/tiptap/issues/1520
      requestAnimationFrame(() => {
        if (!this.editorView.isDestroyed) {
          this.editorView.focus();
          this.transaction = this.transaction.scrollIntoView()
        }
      })
    }

    if ((this.editorView.hasFocus() && position === null) || position === false) return this /** false return */
    // try {
    // } catch {
    //   // if view.hasFocus fails (view not mounted yet)
    //   // we will return false because there's nothing to focus
    //   return false
    // }

    // we don’t try to resolve a NodeSelection or CellSelection
    if (position === null && !isTextSelection(this.editorView.state.selection)) {
      delayedFocus()
      return this
    }

    // pass through tr.doc instead of editor.state.doc
    // since transactions could change the editors state before this command has been run
    const selection = resolveFocusPosition(this.transaction.doc, position) || this.editorView.state.selection
    const isSameSelection = this.editorView.state.selection.eq(selection)

    if (!isSameSelection) this.transaction.setSelection(selection)

    // `tr.setSelection` resets the stored marks
    // so we’ll restore them if the selection is the same as before
    if (isSameSelection && this.transaction.storedMarks) this.transaction.setStoredMarks(this.transaction.storedMarks)

    delayedFocus()
    return this;
  }
  insertContent(content: Content, position?: number | { from: number, to: number }) {
    let { from, to } = position
      ? typeof position === 'number'
        ? { from: position, to: position }
        : { from: position.from, to: position.to }
      : { from: 0, to: 0 }
    const tr = this.transaction
    try {
      const contentNode = createNodeFromContent(content, this.editorView.state.schema, { errorOnInvalidContent: false, })

      let isOnlyTextContent = true
      let isOnlyBlockContent = true
      const nodes: readonly Node[] = isFragment(contentNode) ? contentNode.content : [contentNode]
      nodes.forEach(node => {
        node.check()
        isOnlyTextContent = isOnlyTextContent ? node.isText && node.marks.length === 0 : false
        isOnlyBlockContent = isOnlyBlockContent ? node.isBlock : false
      })
      // check if we can replace the wrapping node by the newly inserted content
      // example: replace an empty paragraph by an inserted image instead of inserting the image below the paragraph
      if (from === to && isOnlyBlockContent) {
        const { parent } = tr.doc.resolve(from)
        const isEmptyTextBlock = parent.isTextblock && !parent.type.spec.code && !parent.childCount
        if (isEmptyTextBlock) { from -= 1; to += 1 }
      }

      let newContent
      // if there is only plain text we have to use `insertText` because this will keep the current marks
      if (isOnlyTextContent) {
        // if value is string, we can use it directly
        // otherwise if it is an array, we have to join it
        if (Array.isArray(content)) {
          newContent = content.map(item => item.text || '').join('')
        } else if (isProseMirrorContent(content)) {
          newContent = nodes.map(node => node.text ?? '').join('')
        } else if (typeof content === 'object' && !!content && !!content.text) {
          newContent = content.text
        } else {
          newContent = content as string
        }

        tr.insertText(newContent, from, to)
      } else {
        newContent = Fragment.from(nodes)

        const $from = tr.doc.resolve(from)
        const $fromNode = $from.node()
        const fromSelectionAtStart = $from.parentOffset === 0
        const isTextSelection = $fromNode.isText || $fromNode.isTextblock
        const hasContent = $fromNode.content.size > 0

        if (fromSelectionAtStart && isTextSelection && hasContent && isOnlyBlockContent) {
          from = Math.max(0, from - 1)
        }

        tr.replaceWith(from, to, nodes)
      }

      // set cursor at end of inserted content
      // if (options.updateSelection) {
      //   selectionToInsertionEnd(tr, tr.steps.length - 1, -1)
      // }

      // if (options.applyInputRules) {
      //   tr.setMeta('applyInputRules', { from, text: newContent })
      // }

      // if (options.applyPasteRules) {
      //   tr.setMeta('applyPasteRules', { from, text: newContent })
      // }
      return this;
    } catch (e) {
      if (!(e instanceof Error) || !['[prosemirror-tiptap error]: Invalid JSON content', '[prosemirror-tiptap error]: Invalid HTML content'].includes(e.message)) { throw e }
    }
    return this;
  }

  setMark(name: string, attributes?: Record<string, any>) {
    const { selection: { empty, ranges } } = this.transaction
    const type = getMarkType(name, this.editorView.state.schema)
    const tr = this.transaction
    const state = this.editorView.state

    if (empty) {
      const oldAttribs = getMarkAttributes(state, type)
      tr.addStoredMark(type.create({ ...oldAttribs, ...attributes }))
    } else {
      ranges.forEach(range => {
        const from = range.$from.pos,
          to = range.$to.pos
        state.doc.nodesBetween(from, to, (node, pos) => {
          const trimmedFrom = Math.max(pos, from),
            trimmedTo = Math.min(pos + node.nodeSize, to)
          const existingMarkInNode = node.marks.find(m => m.type === type)
          if (existingMarkInNode)
            node.marks.forEach(m => {
              if (m.type !== type) return
              tr.addMark(trimmedFrom, trimmedTo, type.create({ ...m.attrs, ...attributes }))
            })
          else
            tr.addMark(trimmedFrom, trimmedTo, type.create(attributes))
        })
      })
    }

    return this;
  }

  unsetMark(name: string, options?: { extendEmptyMarkRange?: boolean; }) {
    const { extendEmptyMarkRange = false } = options ?? {}
    const { selection } = this.transaction
    const tr = this.transaction

    const type = getMarkType(name, this.editorView.state.schema)
    const { $from, empty, ranges } = selection

    if (empty && extendEmptyMarkRange) {
      const attrs = $from.marks().find(item => item.type === type)?.attrs
      const range = getMarkRange($from, type, attrs)

      let from, to
      if (range) from = range.from, to = range.to
      else from = selection.from, to = selection.to

    } else {
      ranges.forEach(r => tr.removeMark(r.$from.pos, r.$to.pos, type))
    }
    tr.removeStoredMark(type)

    return this;
  }

  isMarkTogglable(name: string, attributes?: Record<string, any>, options?: { extendEmptyMarkRange?: boolean; }): boolean {
    // const { extendEmptyMarkRange = false } = options || {}
    const type = getMarkType(name, this.editorView.state.schema)
    const isMarkActive = isActive(this.editorView.state, name, attributes)
    if (isMarkActive) return true;

    const tmpTx = new ProseMirrorTransaction(this.editorView).setMark(name, attributes)
    return canSetMark(this.editorView.state, tmpTx.currentTransaction, type);
  }
  toggleMark(name: string, attributes?: Record<string, any>, options?: { extendEmptyMarkRange?: boolean; }) {
    const isMarkActive = isActive(this.editorView.state, name, attributes)
    if (isMarkActive) this.unsetMark(name, options);
    this.setMark(name, attributes)

    return this;
  }

  _updateAttribute(tr: Transaction, typeOrName: string | any, attributes: Record<string, any>): TransactionCommand {
    const state = this.editorView.state
    const schemaType = getSchemaTypeNameByName(typeof typeOrName === 'string' ? typeOrName : typeOrName.name, state.schema)
    if (!schemaType) {
      return { status: false, transaction: tr }
    }
    let nodeType: NodeType | null = schemaType === 'node' ? getNodeType(typeOrName, state.schema) : null
    let markType: MarkType | null = schemaType === 'mark' ? getMarkType(typeOrName, state.schema) : null

    let canUpdate = false // this is for canable() method
    tr.selection.ranges.forEach((range: SelectionRange) => {
      const from = range.$from.pos
      const to = range.$to.pos

      let lastPos: number | undefined
      let lastNode: Node | undefined
      let trimmedFrom: number
      let trimmedTo: number

      if (tr.selection.empty) {
        state.doc.nodesBetween(from, to, (node: Node, pos: number) => {
          if (nodeType && nodeType === node.type) {
            canUpdate = true
            trimmedFrom = Math.max(pos, from)
            trimmedTo = Math.min(pos + node.nodeSize, to)
            lastPos = pos
            lastNode = node
          }
        })
      } else {
        state.doc.nodesBetween(from, to, (node: Node, pos: number) => {
          if (pos < from && nodeType && nodeType === node.type) {
            canUpdate = true
            trimmedFrom = Math.max(pos, from)
            trimmedTo = Math.min(pos + node.nodeSize, to)
            lastPos = pos
            lastNode = node
          }

          if (pos >= from && pos <= to) {
            if (nodeType && nodeType === node.type) {
              canUpdate = true
              tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attributes })
            }

            if (markType && node.marks.length) {
              node.marks.forEach((mark: Mark) => {
                if (markType === mark.type) {
                  canUpdate = true
                  const trimmedFrom2 = Math.max(pos, from)
                  const trimmedTo2 = Math.min(pos + node.nodeSize, to)
                  tr.addMark(trimmedFrom2, trimmedTo2, markType.create({ ...mark.attrs, ...attributes, }))
                }
              })
            }
          }
        })
      }

      if (lastNode) {
        if (lastPos !== undefined)
          tr.setNodeMarkup(lastPos, undefined, { ...lastNode.attrs, ...attributes, })

        lastNode.marks.forEach((mark: Mark) => {
          if (markType !== mark.type) return
          tr.addMark(trimmedFrom, trimmedTo, markType.create({ ...mark.attrs, ...attributes, }))
        })
      }
    })

    return { status: canUpdate, transaction: tr }

  }
  updateAttribute(typeOrName: string | any, attributes: Record<string, any>) {
    const { transaction } = this._updateAttribute(this.transaction, typeOrName, attributes)
    this.transaction = transaction
    return this;
  }

  setLink(attributes: LinkMarkAttributes) {
    const { href } = attributes
    if (isAllowedUri(href))
      this.setMark('link', attributes).setMeta('preventAutolink', true)
    return this;
  }

  toggleLink(attributes?: LinkMarkAttributes) {
    const { href } = attributes || {}
    if (href && isAllowedUri(href))
      this.toggleMark('link', attributes, { extendEmptyMarkRange: true }).setMeta('preventAutolink', true)
    return this;
  }

  unsetLink() {
    this.unsetMark('link', { extendEmptyMarkRange: true }).setMeta('preventAutolink', true)
    return this;
  }

  extendMarkRange(name: string) {
    const state = this.editorView.state
    const type = getMarkType(name, state.schema)
    const { doc, selection } = this.transaction
    const { $from, from, to } = selection
    const tr = this.transaction

    const range = getMarkRange($from, type)
    if (range && range.from <= from && range.to >= to)
      tr.setSelection(TextSelection.create(doc, range.from, range.to))
    return this;
  }

  isNodeSettale(name: string, attributes?: Record<string, any>): boolean {
    const state = this.editorView.state
    const type = getNodeType(name, state.schema)
    let applicable = false;
    for (let i = 0; i < state.selection.ranges.length && !applicable; i++) {
      let { $from: { pos: from }, $to: { pos: to } } = state.selection.ranges[i];
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (applicable)
          return false;
        if (!node.isTextblock || node.hasMarkup(type, attributes))
          return;
        if (node.type == type) {
          applicable = true;
        }
        else {
          let $pos = state.doc.resolve(pos), index = $pos.index();
          applicable = $pos.parent.canReplaceWith(index, index + 1, type);
        }
      });
    }
    if (!applicable)
      return false;
    return true;
  }

  setNode(name: string, attributes?: Record<string, any>, disableCopyAttrib?: boolean) {
    if (!this.editorView) return this

    const tr = this.transaction
    const state = this.editorView.state
    const type = getNodeType(name, state.schema)
    if (!type.isTextblock) { console.warn('[prosemirror-tiptap warn]: Currently "setNode()" only supports text block nodes.'); return this /** false return */ }

    let attributesToCopy: Record<string, any> | undefined = {}
    if (!disableCopyAttrib && tr.selection.$anchor.sameParent(tr.selection.$head))
      attributesToCopy = tr.selection.$anchor.parent.attrs

    const attrs = { ...attributesToCopy, ...attributes }
    for (let i = 0; i < tr.selection.ranges.length; i++) {
      let { $from: { pos: from }, $to: { pos: to } } = tr.selection.ranges[i];
      tr.setBlockType(from, to, type, attrs);
    }

    return this;
  }

  setMeta(key: string, value: any) {
    this.transaction = this.transaction.setMeta(key, value)
    return this;
  }

  private _clearNodes(tr: Transaction): TransactionCommand {
    const { selection } = tr
    const { ranges } = selection

    ranges.forEach(({ $from, $to }) => {
      this.editorView.state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
        if (node.type.isText) return

        const { doc, mapping } = tr
        const $mappedFrom = doc.resolve(mapping.map(pos))
        const $mappedTo = doc.resolve(mapping.map(pos + node.nodeSize))
        const nodeRange = $mappedFrom.blockRange($mappedTo)

        if (!nodeRange) return
        const targetLiftDepth = liftTarget(nodeRange)

        if (node.type.isTextblock) {
          const { defaultType } = $mappedFrom.parent.contentMatchAt($mappedFrom.index())
          tr.setNodeMarkup(nodeRange.start, defaultType)
        }

        if (targetLiftDepth || targetLiftDepth === 0)
          tr.lift(nodeRange, targetLiftDepth)
      })
    })
    return { transaction: tr, status: true }
  }

  clearNodes() {
    const { transaction } = this._clearNodes(this.transaction)
    this.transaction = transaction
    return this
  }

  isNodeTogglable(typeOrName: string | any, toggleTypeOrName: string | any, attributes?: Record<string, any>): boolean {
    const state = this.editorView.state
    const type = getNodeType(typeOrName, state.schema)
    if (!type.isTextblock) {
      // console.warn('[prosemirror-tiptap warn]: Currently "setNode()" only supports text block nodes.')
      return false
    }

    return this.isNodeSettale(toggleTypeOrName, attributes)
  }

  toggleNode(typeOrName: string | any, toggleTypeOrName: string | any, attributes?: Record<string, any>) {
    const state = this.editorView.state
    const type = getNodeType(typeOrName, this.editorView.state.schema)
    // const toggleType = getNodeType(toggleTypeOrName, state.schema)
    const isActive = isNodeActive(state, type, attributes)

    if (isActive) this.transaction = this.setNode(toggleTypeOrName, attributes, true).currentTransaction
    else this.transaction = this.setNode(typeOrName, attributes).currentTransaction

    return this;
  }

  selectTextblockEnd() {
    this.transaction = selectTextBlockAtSide(this.transaction, this.editorView.state, 'end')
    return this;
  }

  setTextSelection(from: number, to: number) {
    const { doc: currentDocState } = this.transaction
    const minPositionInDocument = TextSelection.atStart(currentDocState).from,
      maxPositionInDocument = TextSelection.atEnd(currentDocState).to
    const clippedPosition = (pos: number) => minMax(pos, minPositionInDocument, maxPositionInDocument)
    const selection = TextSelection.create(currentDocState, clippedPosition(from), clippedPosition(to))
    this.transaction = this.transaction.setSelection(selection)
    return this;
  }

  setNodeSelection(position: number) {
    const { doc: currentDocState } = this.transaction
    const clippedPosition = minMax(position, 0, currentDocState.content.size - 1)
    const selection = NodeSelection.create(currentDocState, clippedPosition)
    this.transaction = this.transaction.setSelection(selection)
    return this;
  }

  // schema-list extensions
  /////////////////////////////////////////// NOT IN INTERFACE //////
  listItemLiftable(typeOrName: string | any) {
    const state = this.editorView.state
    let tr = this.transaction
    const type = getNodeType(typeOrName, state.schema)
    let { $from, $to } = tr.selection;
    let range = $from.blockRange($to, node => (node.childCount > 0 && !!node.firstChild && isItem(type, node.firstChild.type)));
    if (!range) return this /** false return */
    let cmd = isItem(type, $from.node(range.depth - 1).type)
      ? liftToOuterList(tr, range) // Inside a parent list 
      : liftOutOfList(tr, range) // Outer list node

    return cmd.status
  }

  /////////////////////////////////////////// NOT IN INTERFACE //////
  private _liftListItem(tr: Transaction, typeOrName: string | any): TransactionCommand {
    const state = this.editorView.state
    const type = getNodeType(typeOrName, state.schema)
    let { $from, $to } = tr.selection;
    let range = $from.blockRange($to, node => (node.childCount > 0 && !!node.firstChild && isItem(type, node.firstChild.type)));
    if (!range) return { transaction: tr, status: false } /** false return */
    let cmd = isItem(type, $from.node(range.depth - 1).type)
      ? liftToOuterList(tr, range) // Inside a parent list 
      : liftOutOfList(tr, range) // Outer list node

    if (!cmd.status) return { transaction: tr, status: false } /** false return */
    this.transaction = cmd.transaction

    return { transaction: tr, status: true }
  }

  liftListItem(typeOrName: string | any) {
    const { transaction, status } = this._liftListItem(this.transaction, typeOrName)
    if (status) this.transaction = transaction
    return this
  }

  lift(typeOrName: string | any) {
    const state = this.editorView.state
    const tr = this.transaction

    const type = getNodeType(typeOrName, state.schema)
    const isActive = isNodeActive(state, type, /** attributes */ {})
    if (!isActive) return this; /** false return */

    let { $from, $to } = tr.selection;
    let range = $from.blockRange($to), target = range && liftTarget(range);
    if (!target || !range) return this; /** false return */

    // if (dispatch)
    //   dispatch(state.tr.lift(range, target).scrollIntoView());
    tr.lift(range, target).scrollIntoView()
    return this
  }

  // liftEmptyBlock() {
  //   const state = this.editorView.state
  //   const selection = tr.selection
  //   const tr = this.transaction
  //   if (!isTextSelection(selection)) { return this; /** false return */ }
  //   let { $cursor } = tr.selection as TextSelection;
  //   if (!$cursor || $cursor.parent.content.size) return this; /** false return */
  //   if ($cursor.depth > 1 && $cursor.after() != $cursor.end(-1)) {
  //     let before = $cursor.before();
  //     if (canSplit(state.doc, before)) {
  //       // if (dispatch)
  //       // dispatch(state.tr.split(before).scrollIntoView());
  //       tr.split(before).scrollIntoView()
  //       return this;
  //     }
  //   }

  //   let range = $cursor.blockRange(), target = range && liftTarget(range);
  //   if (!target || !range) return this; /** false return */
  //   // if (dispatch)
  //   // dispatch(state.tr.lift(range, target).scrollIntoView());
  //   tr.lift(range, target).scrollIntoView()
  //   return this;
  // }

  toggleWrap(typeOrName: string | any, attributes?: Record<string, any>) {
    const state = this.editorView.state
    const type = getNodeType(typeOrName, state.schema)
    const isActive = isNodeActive(state, type, attributes)

    if (isActive) this.lift(type)
    else this.wrapIn(type, attributes)

    return this
  }

  isWrapTogglable(typeOrName: string | any, attributes?: Record<string, any>): boolean {
    const state = this.editorView.state
    const nodeType = getNodeType(typeOrName, state.schema)
    let { $from, $to } = state.selection;
    let range = $from.blockRange($to), wrapping = range && findWrapping(range, nodeType, attributes);
    if (!wrapping)
      return false;
    return true
  }

  isListTogglable(listTypeOrName: string | any, itemTypeOrName: string | any, keepMarks?: boolean, attributes?: Record<string, any>): boolean {
    if (!this.toggleList) return false
    const { status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, keepMarks, attributes, false)
    return status;
  }

  isTaskListTogglable(): boolean {
    if (!this.toggleTaskList) return false
    const listTypeOrName = "taskList", itemTypeOrName = "taskItem"
    const { status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, undefined, {}, true)
    return status

  }

  isBulletListTogglable(): boolean {
    if (!this.toggleBulletList) return false
    const listTypeOrName = "bulletList", itemTypeOrName = "listItem"
    const { status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, undefined, {}, true)
    return status
  }

  isOrderedListTogglable(): boolean {
    if (!this.toggleOrderedList) return false
    const listTypeOrName = "orderedList", itemTypeOrName = "listItem"
    const { status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, undefined, {}, true)
    return status
  }

  /////////////////////////////////////////// NOT IN INTERFACE //////
  _wrapInList(tr: Transaction, typeOrName: string | NodeType, attributes?: Record<string, any>): TransactionCommand {
    const state = this.editorView.state
    const type = getNodeType(typeOrName, state.schema)
    let { $from, $to } = state.selection;
    let range = $from.blockRange($to);
    if (!range) return { transaction: tr, status: false }; /** false return */
    // let tr = this.transaction
    if (!wrapRangeInList(tr, range, type, attributes)) return { transaction: tr, status: false };; /** false return */
    tr.scrollIntoView()
    return { transaction: tr, status: true };
  }

  wrapInList(typeOrName: string | NodeType, attributes?: Record<string, any>): this {
    const { transaction, status } = this._wrapInList(this.transaction, typeOrName, attributes)
    if (status) this.transaction = transaction
    return this
  }
  /////////////////////////////////////////// NOT IN INTERFACE //////

  wrapIn(typeOrName: string | any, attributes?: Record<string, any>) {
    const state = this.editorView.state
    const type = getNodeType(typeOrName, state.schema)
    let { $from, $to } = state.selection;
    let range = $from.blockRange($to),
      wrapping = range && findWrapping(range, type, attributes)
    if (!wrapping || !range) return this; /** false return */

    // if (dispatch) dispatch(state.tr.wrap(range, wrapping).scrollIntoView());
    this.transaction = this.transaction.wrap(range, wrapping).scrollIntoView()
    return this;
  }

  private _toggleList(tr: Transaction, listTypeOrName: string | any, itemTypeOrName: string | any, keepMarks?: boolean, attributes?: Record<string, any>, dispatchable: boolean = false): TransactionCommand {
    const state = this.editorView.state
    const { selection, storedMarks } = state
    const { $from, $to } = selection
    const range = $from.blockRange($to)
    if (!range) return { transaction: tr, status: false } /** false return */

    // Treat a sole top-level list selected with Ctrl/Cmd+A as the active list,
    // since findParentNode cannot detect it from the document root.
    const isAllSelection = selection.from === 0 && selection.to === state.doc.content.size
    const topLevelNodes = state.doc.content.content
    const soloTopLevelNode = topLevelNodes.length === 1 ? topLevelNodes[0] : null
    const allSelectionList =
      isAllSelection && soloTopLevelNode && isList(soloTopLevelNode.type.name)
        ? { node: soloTopLevelNode, pos: 0, depth: 0 }
        : null
    const hasWholeDocSelectedList = !!allSelectionList
    const parentList = findTheClosestParentNode($from, ({ node }) => isList(node.type.name))
    const isInsideExistingList = !!parentList && range.depth >= 1 && range.depth - parentList.depth <= 1
    const currentList = parentList ?? allSelectionList

    const listType = getNodeType(listTypeOrName, state.schema)
    if ((isInsideExistingList || hasWholeDocSelectedList) && currentList) {
      const itemType = getNodeType(itemTypeOrName, state.schema)
      if (currentList.node.type === listType) {
        if (isAllSelection && hasWholeDocSelectedList) {
          const nextSelection = createInnerSelectionForWholeDocList(tr)
          if (!nextSelection) return { status: false, transaction: tr }
          tr.setSelection(nextSelection)
          const { transaction: tr2, status } = this._liftListItem(tr, itemType)
          return { status: status, transaction: tr2 }
        }
        const { transaction: tr2, status } = this._liftListItem(tr, itemType)
        return { status: status, transaction: tr2 }
      }

      if (isList(currentList.node.type.name) && listType.validContent(currentList.node.content)) {
        tr.setNodeMarkup(currentList.pos, listType)
        const cmd1 = joinListBackwards(tr, listType)
        const cmd2 = joinListForwards(cmd1.transaction, listType)
        return { status: cmd1.status && cmd2.status, transaction: cmd2.transaction }
      }

      if (isList(currentList.node.type.name)) {
        const currentItemType = currentList.node.firstChild?.type

        if (currentItemType && currentItemType !== itemType) {
          const convertedItems = convertListItems(currentList.node, {
            listType,
            itemType,
            isListNode: node => isList(node.type.name),
          })

          const convertedContent = convertedItems ? Fragment.from(convertedItems) : null
          if (!convertedContent || !listType.validContent(convertedContent)) return { transaction: tr, status: false }

          const { $anchor, $head } = tr.selection
          const anchorParent = $anchor.parent
          const headParent = $head.parent
          const anchorOffset = $anchor.parentOffset
          const headOffset = $head.parentOffset
          let newList: Node

          try {
            newList = listType.create(attributes, convertedContent)
          } catch {
            return { transaction: tr, status: false }
          }

          tr.replaceWith(currentList.pos, currentList.pos + currentList.node.nodeSize, newList)

          if (anchorParent.inlineContent && headParent.inlineContent) {
            const anchorParentPos = findNodePosition(newList, anchorParent)
            const headParentPos = findNodePosition(newList, headParent)

            if (anchorParentPos !== null && headParentPos !== null) {
              const anchor = currentList.pos + anchorParentPos + 2 + anchorOffset
              const head = currentList.pos + headParentPos + 2 + headOffset
              tr.setSelection(TextSelection.create(tr.doc, anchor, head))
            }
          }

          const cmd1 = joinListBackwards(tr, listType)
          const cmd2 = joinListForwards(cmd1.transaction, listType)
          return { status: cmd1.status && cmd2.status, transaction: cmd2.transaction }
        }
      }
    }

    const marks = storedMarks || (selection.$to.parentOffset && selection.$from.marks())
    if (!keepMarks || !marks || !dispatchable) {
      let cmd1 = this._wrapInList(tr, listType, attributes)
      let status = cmd1.status
      if (!cmd1.status) {
        cmd1 = this._clearNodes(cmd1.transaction)
        status = cmd1.status
      }
      const cmd2 = this._wrapInList(cmd1.transaction, listType, attributes)
      status &&= cmd2.status
      const cmd3 = joinListBackwards(cmd2.transaction, listType)
      status &&= cmd3.status
      const cmd4 = joinListForwards(cmd3.transaction, listType)
      status &&= cmd4.status
      return { status, transaction: tr }
    }

    const splittableMarks = getSplittableMarks()
    const filteredMarks = marks.filter(mark => splittableMarks.map(sm => sm.name).includes(mark.type.name))
    tr.ensureMarks(filteredMarks)
    let cmd1 = this._wrapInList(tr, listType, attributes)
    let status = cmd1.status
    if (!status) {
      cmd1 = this._clearNodes(cmd1.transaction)
      status = cmd1.status
    }
    const cmd2 = this._wrapInList(cmd1.transaction, listType, attributes)
    status &&= cmd2.status
    const cmd3 = joinListBackwards(cmd2.transaction, listType)
    status &&= cmd3.status
    const cmd4 = joinListForwards(cmd3.transaction, listType)
    status &&= cmd4.status
    return { status, transaction: cmd4.transaction }
  }


  toggleList(listTypeOrName: string | any, itemTypeOrName: string | any, keepMarks?: boolean, attributes?: Record<string, any>) {
    const { transaction, status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, keepMarks, attributes, true)
    if (status) this.transaction = transaction
    return this
  }
  toggleTaskList() {
    const listTypeOrName = "taskList", itemTypeOrName = "taskItem"
    const { transaction, status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, undefined, {}, true)
    if (status) this.transaction = transaction
    return this
  }
  toggleBulletList() {
    // const ListItemName = 'listItem'
    // const TextStyleName = 'textStyle'

    const listTypeOrName = "bulletList", itemTypeOrName = "listItem"
    const { transaction, status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, undefined, {}, true)
    if (status) this.transaction = transaction
    return this

  }
  toggleOrderedList() {
    const listTypeOrName = "orderedList", itemTypeOrName = "listItem"
    const { transaction, status } = this._toggleList(this.transaction, listTypeOrName, itemTypeOrName, undefined, {}, true)
    if (status) this.transaction = transaction
    return this
  }
  _setTextAlign(tr: Transaction, align: TextAlign): TransactionCommand {
    const alignments: string[] = ['left', 'center', 'right', 'justify']
    if (!alignments.includes(align)) {
      return { status: false, transaction: tr }
    }
    const types: string[] = ['heading', 'paragraph']
    let currentTr = tr
    let anyUpdated = false

    for (const type of types) {
      const result = this._updateAttribute(currentTr, type, { textAlign: align })
      currentTr = result.transaction
      if (result.status) anyUpdated = true
    }

    return { transaction: currentTr, status: anyUpdated }
  }

  isTextAlignUsable(align: TextAlign): boolean {
    if (!this.setTextAlign) return false
    const { status } = this._setTextAlign(this.transaction, align)
    return status
  }

  setTextAlign(align: TextAlign) {
    const { status, transaction } = this._setTextAlign(this.transaction, align)
    if (status) this.transaction = transaction
    return this
  }

  commit(): boolean {
    try {
      this.editorView.dispatch(this.transaction); return true
    } catch (e) {
      console.log(`[prosemirror-transaction]: ${e}`)
      return false
    }
  }

}

function isTextSelection(value: unknown): value is TextSelection { return value instanceof TextSelection }

type FocusPosition = 'start' | 'end' | 'all' | number | boolean | null
function resolveFocusPosition(doc: Node, position: FocusPosition = null): Selection | null {
  if (!position) return null

  const selectionAtStart = Selection.atStart(doc)
  const selectionAtEnd = Selection.atEnd(doc)

  if (position === 'start' || position === true) return selectionAtStart
  if (position === 'end') return selectionAtEnd

  const minPos = selectionAtStart.from
  const maxPos = selectionAtEnd.to

  if (position === 'all')
    return TextSelection.create(doc, minMax(0, minPos, maxPos), minMax(doc.content.size, minPos, maxPos))
  return TextSelection.create(doc, minMax(position, minPos, maxPos), minMax(position, minPos, maxPos),)
}

function selectTextBlockAtSide(currentTr: Transaction, state: EditorState, side: 'start' | 'end') {
  // let select = state.selection,
  let select = currentTr.selection,
    $pos = side === 'start' ? select.$from : select.$to;

  let depth = $pos.depth
  while ($pos.node(depth).isInline) {
    if (depth < 0) return currentTr
    depth--
  }

  if (!$pos.node(depth).isTextblock) return currentTr

  const selectionAnchor = side === 'start' ? $pos.start(depth) : $pos.end(depth)
  const txtSelection = TextSelection.create(state.doc, selectionAnchor)
  currentTr = currentTr.setSelection(txtSelection)
  return currentTr
}

function canSetMark(state: EditorState, tr: Transaction, newMarkType: MarkType) {
  const { selection } = tr
  let cursor: ResolvedPos | null = null

  if (isTextSelection(selection)) {
    cursor = selection.$cursor
  }

  if (cursor) {
    const currentMarks = state.storedMarks ?? cursor.marks()
    const parentAllowsMarkType = cursor.parent.type.allowsMarkType(newMarkType)

    // There can be no current marks that exclude the new mark, and the parent must allow this mark type
    return (parentAllowsMarkType &&
      (!!newMarkType.isInSet(currentMarks) ||
        !currentMarks.some(mark => mark.type.excludes(newMarkType))))
  }

  const { ranges } = selection

  return ranges.some(({ $from, $to }) => {
    let someNodeSupportsMark =
      $from.depth === 0
        ? state.doc.inlineContent && state.doc.type.allowsMarkType(newMarkType)
        : false

    state.doc.nodesBetween($from.pos, $to.pos, (node, _pos, parent) => {
      // If we already found a mark that we can enable, return false to bypass the remaining search
      if (someNodeSupportsMark) return false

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

function createInnerSelectionForWholeDocList(tr: Transaction) {
  const doc = tr.doc
  const list = doc.firstChild

  if (!list) {
    return null
  }

  // Move the root AllSelection into the list so liftListItem can operate
  // while preserving a valid text selection.
  const $start = doc.resolve(1)
  const $end = doc.resolve(list.nodeSize - 1)

  return TextSelection.between($start, $end)
}
