// The rules a schema cannot say and that need no panel catalogue.
import type { LayoutDocument } from './document.ts';
import { jsonPointer, makeFinding, type Finding } from './findings.ts';
import { MAX_DEPTH, MAX_PANELS } from './limits.ts';
import { depthOf, placements, walkNodes } from './tree.ts';

/** In the order of the checks; `sortFindings` orders them for a person. */
export function checkStructure(doc: LayoutDocument): Finding[] {
  const findings: Finding[] = [];
  const placed = new Set<string>();
  const refs = placements(doc.root);
  if (refs.length === 0) findings.push(makeFinding('root_empty', '/root'));
  for (const { id, path } of refs) {
    if (placed.has(id)) findings.push(makeFinding('panel_id_duplicate', jsonPointer(path), { hint: { id } }));
    // `hasOwn`: `constructor` is a valid panel id
    else if (!Object.hasOwn(doc.panels, id)) {
      findings.push(makeFinding('panel_ref_missing', jsonPointer(path), { hint: { id } }));
    }
    placed.add(id);
  }

  for (const { node, path, ancestors } of walkNodes(doc.root)) {
    if (node.type === 'tabs' && !node.items.includes(node.active)) {
      findings.push(makeFinding('tabs_active_invalid', jsonPointer([...path, 'active'])));
    }
    const parent = ancestors.at(-1);
    const child = parent?.split.children[parent.index];
    if (child?.min !== undefined && 'px' in child.size && child.size.px < child.min.px) {
      findings.push(
        makeFinding('size_below_min', jsonPointer([...path.slice(0, -1), 'size']), { hint: { minPx: child.min.px } }),
      );
    }
  }

  const ids = Object.keys(doc.panels);
  for (const id of ids) {
    if (!placed.has(id)) findings.push(makeFinding('panel_unplaced', jsonPointer(['panels', id])));
  }
  if (ids.length > MAX_PANELS) {
    findings.push(makeFinding('panel_limit', '/panels', { hint: { maxPanels: MAX_PANELS } }));
  }
  if (depthOf(doc.root) > MAX_DEPTH) {
    findings.push(makeFinding('layout_depth', '/root', { hint: { maxDepth: MAX_DEPTH } }));
  }
  return findings;
}
