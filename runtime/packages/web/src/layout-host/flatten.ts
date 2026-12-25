// The one narrow rule of the layout host (ADR 0125): below the narrow query the whole layout is one tab group over its
// panels in document order, whatever its splits and tab groups say. A wide layout that does not fit has no rule here: the
// validator refuses it (`min_width_overflow`, ADR 0120).
import { placedIds, type LayoutNode } from '@mcs/shared/layout';

export function flattenForNarrow(root: LayoutNode, narrow: boolean): LayoutNode {
  if (!narrow) return root;
  const items = placedIds(root);
  const [first, second] = items;
  if (first === undefined) return root;
  return second === undefined ? { type: 'panel', id: first } : { type: 'tabs', active: first, items };
}
