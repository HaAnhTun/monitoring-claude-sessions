// The semantic rules of a layout (ADR 0120): the structure rules, then what only the panel catalogue knows. A panel type is
// resolved through the port and nowhere else. Nothing throws: the engine that calls this holds every terminal.
import type { PanelBinding, PanelCatalogue, PanelTypeFacts } from './catalogue.ts';
import type { LayoutDocument, LayoutNode, LocalizedText, PanelInstance } from './document.ts';
import { jsonPointer, makeFinding, sortFindings, type Finding, type JsonPatchOp } from './findings.ts';
import { certifyFixes } from './fixes.ts';
import { FINDINGS_MAX, MAX_VISIBLE_TERMINALS } from './limits.ts';
import { nearNames, parseLayoutValue } from './parse.ts';
import { checkStructure } from './structure.ts';
import { placedIds, walkNodes } from './tree.ts';
import { REFERENCE_WIDTH_PX, columnWidths, minWidths } from './width.ts';

export interface ValidateOptions {
  /**
   * The layout the document replaces, such as the applied one. A type that the catalogue does not know is an error, unless
   * the base already holds it: then the host keeps its placeholder and the finding is a warning.
   */
  readonly base?: LayoutDocument | undefined;
}

interface Instance {
  readonly id: string;
  readonly instance: PanelInstance;
  /** `undefined` for a type the catalogue does not know. */
  readonly facts: PanelTypeFacts | undefined;
}

const panelPath = (id: string, ...rest: string[]): string => jsonPointer(['panels', id, ...rest]);

/** The panels in document order, then the parked ones by id. */
function instancesOf(doc: LayoutDocument, catalogue: PanelCatalogue): { placed: Instance[]; parked: Instance[] } {
  const instance = (id: string): Instance[] => {
    const found = Object.hasOwn(doc.panels, id) ? doc.panels[id] : undefined;
    return found === undefined ? [] : [{ id, instance: found, facts: catalogue.get(found.use) }];
  };
  const ids = placedIds(doc.root);
  const inTree = new Set(ids);
  const rest = Object.keys(doc.panels)
    .filter((id) => !inTree.has(id))
    .sort();
  return { placed: ids.flatMap(instance), parked: rest.flatMap(instance) };
}

/** What a person sees: each panel node and the active item of each tab group. */
function visibleIds(root: LayoutNode): Set<string> {
  return new Set(
    walkNodes(root).flatMap(({ node }) => {
      if (node.type === 'panel') return [node.id];
      if (node.type !== 'tabs') return [];
      // the first item stands in for an active one that is not there, as after the repair
      const shown = node.items.includes(node.active) ? node.active : node.items[0];
      return shown === undefined ? [] : [shown];
    }),
  );
}

function typeFindings(all: readonly Instance[], catalogue: PanelCatalogue, base: ValidateOptions['base']): Finding[] {
  const kept = new Set(Object.values(base?.panels ?? {}).map((panel) => panel.use));
  return all.flatMap(({ id, instance: { use }, facts }) => {
    const path = panelPath(id, 'use');
    if (facts === undefined) {
      const known = kept.has(use);
      const near = nearNames(use, catalogue.ids()).sort();
      const [only, more] = near;
      const fix: JsonPatchOp[] | undefined =
        known || only === undefined || more !== undefined ? undefined : [{ op: 'replace', path, value: only }];
      return [
        makeFinding('panel_type_unknown', path, {
          ...(known ? { severity: 'warning' } : {}),
          message: `"${use}" is not a panel type`,
          hint: near.length === 0 ? undefined : { didYouMean: near },
          fix,
        }),
      ];
    }
    if (facts.available) return [];
    return [
      makeFinding('panel_type_unavailable', path, {
        hint: facts.reason === undefined ? undefined : { reason: facts.reason },
      }),
    ];
  });
}

/** What `checkConfig` of the port reports, with the path of the panel in front. */
function configFindings({ id, instance, facts }: Instance): Finding[] {
  const at = panelPath(id, 'config');
  try {
    return (facts?.checkConfig?.(instance.config) ?? []).map((finding) => ({
      ...finding,
      path: `${at}${finding.path}`,
      ...(finding.fix === undefined ? {} : { fix: finding.fix.map((op) => ({ ...op, path: `${at}${op.path}` })) }),
    }));
  } catch {
    return [makeFinding('config_invalid', at, { hint: { issue: 'check_failed' } })];
  }
}

function singleFindings(all: readonly Instance[]): Finding[] {
  const seen = new Set<string>();
  return all.flatMap(({ id, instance: { use }, facts }) => {
    if (facts?.single !== true) return [];
    if (!seen.has(use)) {
      seen.add(use);
      return [];
    }
    return [makeFinding('instances_single', panelPath(id, 'use'))];
  });
}

/** `null` for a config that says nothing and for a catalogue that fails; `checkConfig` reports the config. */
function bindingOf({ instance, facts }: Instance): PanelBinding | null {
  try {
    return facts?.bindingOf(instance.config) ?? null;
  } catch {
    return null;
  }
}

/** Two views of one session would take the terminal size back from each other, hidden tabs included. */
function bindingFindings(placed: readonly Instance[]): Finding[] {
  const taken = new Map<string, string>();
  return placed.flatMap((entry) => {
    const binding = bindingOf(entry);
    if (binding === null) return [];
    const name = binding.kind === 'selected' ? binding.kind : `slot ${binding.slot}`;
    const other = taken.get(name);
    if (other === undefined) {
      taken.set(name, entry.id);
      return [];
    }
    if (binding.kind === 'selected') {
      return [makeFinding('terminal_bind_duplicate', panelPath(entry.id, 'config'), { hint: { other } })];
    }
    const hint = { other, slot: binding.slot };
    return [makeFinding('slot_duplicate', panelPath(entry.id, 'config', 'slot'), { hint })];
  });
}

function terminalFindings(placed: readonly Instance[], visible: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  const shown = placed.filter((entry) => visible.has(entry.id));
  const terminals = shown.filter((entry) => entry.facts?.sessionClass === true).map((entry) => entry.id);
  if (terminals.length > MAX_VISIBLE_TERMINALS) {
    const hint = { maxVisible: MAX_VISIBLE_TERMINALS, panels: terminals };
    findings.push(makeFinding('terminals_visible_limit', '/root', { hint }));
  }
  const follower = placed.find((entry) => entry.facts?.available === true && bindingOf(entry)?.kind === 'selected');
  const canStart = shown.some(({ facts }) => facts?.available === true && facts.sessionEntry);
  if (follower !== undefined && !canStart) findings.push(makeFinding('no_session_entry', panelPath(follower.id)));
  return findings;
}

/** The outermost rows that do not fit: what is inside one is part of its problem. */
function widthFindings(doc: LayoutDocument, catalogue: PanelCatalogue): Finding[] {
  const widths = minWidths(doc, catalogue);
  const reported = new Set<LayoutNode>();
  return walkNodes(doc.root).flatMap(({ node, path, ancestors }) => {
    const width = widths.get(node) ?? 0;
    if (node.type !== 'split' || node.dir !== 'row' || width <= REFERENCE_WIDTH_PX) return [];
    if (ancestors.some(({ split }) => reported.has(split))) return [];
    reported.add(node);
    const hint = {
      minWidthPx: width,
      referenceWidthPx: REFERENCE_WIDTH_PX,
      overPx: width - REFERENCE_WIDTH_PX,
      columns: columnWidths(doc, catalogue, node),
    };
    return [makeFinding('min_width_overflow', jsonPointer(path), { hint })];
  });
}

function textFindings(doc: LayoutDocument, all: readonly Instance[]): Finding[] {
  const texts: [string, LocalizedText | undefined][] = [
    ['/title', doc.title],
    ['/description', doc.description],
    ...all.map(({ id, instance }): [string, LocalizedText | undefined] => [panelPath(id, 'title'), instance.title]),
  ];
  return texts.flatMap(([path, text]) =>
    typeof text === 'object' && text.vi === undefined ? [makeFinding('i18n_missing', path)] : [],
  );
}

/** The repairs of structure findings that have one right answer, by the path of the finding. */
function structureRepairs(root: LayoutNode): Map<string, JsonPatchOp> {
  const repairs = new Map<string, JsonPatchOp>();
  for (const { node, path, ancestors } of walkNodes(root)) {
    const [first] = node.type === 'tabs' ? node.items : [];
    if (node.type === 'tabs' && first !== undefined && !node.items.includes(node.active)) {
      const at = jsonPointer([...path, 'active']);
      repairs.set(`tabs_active_invalid ${at}`, { op: 'replace', path: at, value: first });
    }
    const parent = ancestors.at(-1);
    const child = parent?.split.children[parent.index];
    if (child?.min !== undefined && 'px' in child.size && child.size.px < child.min.px) {
      const at = jsonPointer([...path.slice(0, -1), 'size']);
      repairs.set(`size_below_min ${at}`, { op: 'replace', path: `${at}/px`, value: child.min.px });
    }
  }
  return repairs;
}

/** Every finding, with the fixes still to be proved. */
function findingsOf(doc: LayoutDocument, catalogue: PanelCatalogue, base: ValidateOptions['base']): Finding[] {
  const { placed, parked } = instancesOf(doc, catalogue);
  const all = [...placed, ...parked];
  const repairs = structureRepairs(doc.root);
  const structure = checkStructure(doc).map((finding) => {
    const repair = repairs.get(`${finding.code} ${finding.path}`);
    return repair === undefined ? finding : { ...finding, fix: [repair] };
  });
  return [
    ...structure,
    ...typeFindings(all, catalogue, base),
    ...all.flatMap(configFindings),
    ...singleFindings(all),
    ...bindingFindings(placed),
    ...terminalFindings(placed, visibleIds(doc.root)),
    ...widthFindings(doc, catalogue),
    ...textFindings(doc, all),
  ];
}

/**
 * The findings of a parsed document, errors first, at most `FINDINGS_MAX`. A fix is in the list only when applying it
 * removes its finding and adds no error.
 */
export function validateLayout(
  doc: LayoutDocument,
  catalogue: PanelCatalogue,
  options: ValidateOptions = {},
): Finding[] {
  try {
    const found = findingsOf(doc, catalogue, options.base);
    return certifyFixes(doc, sortFindings(found).slice(0, FINDINGS_MAX), found, (fixed) => {
      const parsed = parseLayoutValue(fixed);
      return parsed.ok ? findingsOf(parsed.doc, catalogue, options.base) : undefined;
    });
  } catch (error) {
    return [makeFinding(error instanceof RangeError ? 'json_too_deep' : 'layout_schema', '')];
  }
}
