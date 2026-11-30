import { minMax } from '@/libs/math.util'
import type { Node } from 'prosemirror-model'
import { Selection, TextSelection } from 'prosemirror-state'

export type FocusPosition = 'start' | 'end' | 'all' | number | boolean | null

export function resolveFocusPosition(
  doc: Node,
  position: FocusPosition = null,
): Selection | null {
  if (!position) return null

  const selectionAtStart = Selection.atStart(doc)
  const selectionAtEnd = Selection.atEnd(doc)

  if (position === 'start' || position === true) return selectionAtStart
  if (position === 'end') return selectionAtEnd

  const minPos = selectionAtStart.from
  const maxPos = selectionAtEnd.to

  return position === 'all'
    ? TextSelection.create(doc, minMax(0, minPos, maxPos), minMax(doc.content.size, minPos, maxPos))
    : TextSelection.create(doc, minMax(position, minPos, maxPos), minMax(position, minPos, maxPos))
}
