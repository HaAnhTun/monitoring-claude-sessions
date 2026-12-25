// The views of `customize catalog` (ADR 0128): each has the data of `--json` and the dense text. Pure builders over the
// ports; a command only wires them.
import type {
  ExampleCatalogEntry,
  LimitsCatalog,
  PanelCatalogEntry,
  PanelConfigField,
  PanelListEntry,
  SourceCatalog,
} from '../cli/customize-results.ts';
import { CUSTOMIZE_BUDGETS } from './budgets.ts';
import { fitBytes, utf8ByteLength } from './bytes.ts';
import { LAYOUT_LIMITS, type JsonValue } from './layout-port.ts';
import { reasonText } from './reasons.ts';
import {
  FIELD_RANGES,
  LIFECYCLE_STATES,
  PANEL_CATEGORIES,
  localize,
  sampleDataConfig,
  type PanelDefinition,
  type PanelField,
  type RegistryPanel,
} from './registry-port.ts';
import type { DataSourcesPort } from './sources-port.ts';

/** A row of the panel list, under the budget with room for a header and 24 rows. */
const PANEL_ROW_MAX = 160;
const SUMMARY_MAX = 100;
const EXAMPLE_ROW_MAX = 120;

const firstSentence = (text: string): string => {
  const end = text.indexOf('. ');
  return fitBytes(end === -1 ? text : text.slice(0, end + 1), SUMMARY_MAX);
};

function rank(panel: RegistryPanel): number {
  return PANEL_CATEGORIES.indexOf(panel.definition.category);
}

export function panelList(panels: readonly RegistryPanel[]): PanelListEntry[] {
  return [...panels]
    .sort((a, b) => rank(a) - rank(b) || (a.type < b.type ? -1 : 1))
    .map((panel) => ({
      id: panel.type,
      category: panel.definition.category,
      available: panel.available,
      reason: panel.available ? null : reasonText(panel.reason),
      instances: panel.definition.instances,
      summary: firstSentence(localize(panel.definition.description, 'en')),
    }));
}

export function renderPanelList(entries: readonly PanelListEntry[]): string {
  const rows = entries.map((entry) => {
    const state = entry.available ? 'available' : 'unavailable';
    const row = `${entry.id.padEnd(18)} ${entry.category.padEnd(10)} ${state} ${entry.instances} ${entry.reason ?? entry.summary}`;
    return fitBytes(row, PANEL_ROW_MAX);
  });
  return `${['id  category  availability  instances  what it shows', ...rows].join('\n')}\n`;
}

/** A value of the field that is not its default, so a copied op changes something. */
function sampleValue(field: PanelField): JsonValue {
  switch (field.type) {
    case 'boolean':
      return field.default !== true;
    case 'int':
    case 'number':
    case 'duration': {
      const base = field.default;
      if (base === undefined) return field.min ?? 1;
      return field.max === undefined || base + 1 <= field.max ? base + 1 : (field.min ?? base - 1);
    }
    case 'enum':
      return (
        field.options.map((option) => option.value).find((value) => value !== field.default) ??
        field.options[0]?.value ??
        ''
      );
    case 'range':
      return FIELD_RANGES.find((value) => value !== field.default) ?? FIELD_RANGES[0];
    case 'multi-enum':
      return field.options.slice(0, 1).map((option) => option.value);
    case 'state-filter':
      return LIFECYCLE_STATES.slice(0, 1).map(String);
    case 'string':
      return 'a';
    case 'string-list':
      return ['a'];
    case 'session':
      return { source: 'context' };
    case 'folder':
      return null;
  }
}

/** The config that sets `key` to `value`, with the required fields that this value switches on. */
function configFor(definition: PanelDefinition, key: string, value: JsonValue): Record<string, JsonValue> {
  const needed = definition.fields.filter(
    (field) => field.required === true && field.showWhen?.key === key && field.showWhen.equals === value,
  );
  const entries = needed.map((field): [string, JsonValue] => [field.key, sampleValue(field)]);
  return Object.fromEntries<JsonValue>([[key, value], ...entries]);
}

/**
 * A second panel of a session class must say another session than the selected one: the slot of the name given. `null`
 * for every other type.
 */
function slotConfig(definition: PanelDefinition, slot: string): Record<string, JsonValue> | null {
  if (!definition.sessionClass) return null;
  const bind = definition.fields.find(
    (field) => field.type === 'enum' && field.options.some((option) => option.value === 'slot'),
  );
  if (bind === undefined) return null;
  const config = configFor(definition, bind.key, 'slot');
  return Object.fromEntries(Object.entries(config).map(([key, value]) => [key, key === bind.key ? value : slot]));
}

function addOp(panel: RegistryPanel): Record<string, JsonValue> {
  // the config of a data panel is its whole spec, so an add without one is refused
  const config = panel.definition.configKind === 'data' ? sampleDataConfig() : slotConfig(panel.definition, 'a');
  return {
    op: 'add',
    use: panel.type,
    beside: 'terminal',
    // below, not beside: a third column does not fit the reference width of a row
    side: 'bottom',
    ...(config === null ? {} : { config }),
  };
}

/** A key of a data panel that every config takes. */
const DATA_SET_CONFIG = { refreshSeconds: 30 };

function setOp(panel: RegistryPanel): Record<string, JsonValue> {
  if (panel.definition.configKind === 'data') return { op: 'set', panel: '<instance id>', config: DATA_SET_CONFIG };
  const field = panel.definition.fields.find((candidate) => candidate.showWhen === undefined);
  // a session panel moves from one slot to another, so the op changes the one that `add` made
  const config =
    slotConfig(panel.definition, 'b') ??
    (field === undefined ? null : configFor(panel.definition, field.key, sampleValue(field)));
  return { op: 'set', panel: '<instance id>', ...(config === null ? { title: 'My panel' } : { config }) };
}

function fieldEntry(field: PanelField): PanelConfigField {
  const options =
    'options' in field
      ? field.options.map((option) => option.value)
      : field.type === 'range'
        ? [...FIELD_RANGES]
        : null;
  return {
    key: field.key,
    type: field.type,
    options,
    min: 'min' in field ? (field.min ?? null) : null,
    max: 'max' in field ? (field.max ?? null) : null,
    default: field.default ?? null,
    required: field.required === true,
    showWhen: field.showWhen === undefined ? null : { key: field.showWhen.key, equals: field.showWhen.equals },
  };
}

export function panelDetail(panel: RegistryPanel): PanelCatalogEntry {
  const { definition } = panel;
  const size = definition.size;
  return {
    id: panel.type,
    name: localize(definition.name, 'en'),
    category: definition.category,
    available: panel.available,
    reason: panel.available ? null : reasonText(panel.reason),
    instances: definition.instances,
    description: localize(definition.description, 'en'),
    size: size === undefined ? null : { minWidth: size.min.w, minHeight: size.min.h, compactBelow: size.compactBelow },
    reads: [...definition.permissions],
    fields: definition.fields.map(fieldEntry),
    add: panel.available ? addOp(panel) : null,
    set: panel.available ? setOp(panel) : null,
  };
}

function fieldLine(field: PanelConfigField): string {
  const choices = field.options === null ? '' : ` ${field.options.join('|')}`;
  const bounds = field.min === null && field.max === null ? '' : ` ${String(field.min)}..${String(field.max)}`;
  const fallback = field.default === null ? '' : `  default ${JSON.stringify(field.default)}`;
  const when =
    field.showWhen === null ? '' : `  only with ${field.showWhen.key}=${JSON.stringify(field.showWhen.equals)}`;
  const required = field.required ? '  required' : '';
  return `  config   ${field.key.padEnd(8)} ${field.type}${choices}${bounds}${fallback}${when}${required}`;
}

export function renderPanelDetail(entry: PanelCatalogEntry): string {
  const state = entry.available ? 'available' : 'unavailable';
  const size =
    entry.size === null
      ? ''
      : `size min ${String(entry.size.minWidth)}x${String(entry.size.minHeight)}, compact below ${String(entry.size.compactBelow)}   `;
  const lines = [
    `${entry.id}  ${entry.name}   ${entry.category}  ${state}  instances ${entry.instances}`,
    `  ${entry.description}`,
    `  ${size}reads ${entry.reads.join(', ') || 'nothing'}`,
    ...entry.fields.map(fieldLine),
  ];
  if (entry.reason !== null) lines.push(`  reason ${entry.reason}`);
  if (entry.add !== null) {
    const once = entry.instances === 'single' ? '  (only when the layout holds none)' : '';
    lines.push(`  add  ${JSON.stringify(entry.add)}${once}`);
  }
  if (entry.set !== null) lines.push(`  set  ${JSON.stringify(entry.set)}`);
  return `${lines.join('\n')}\n`;
}

export function sourceCatalog(port: DataSourcesPort): SourceCatalog {
  return { installed: port.installed, sources: port.list().map(({ id, summary }) => ({ id, summary })) };
}

export function renderSourceList(catalog: SourceCatalog): string {
  if (!catalog.installed) return 'Data sources are not installed in this version: there is no data panel yet.\n';
  const rows = catalog.sources.map(({ id, summary }) => fitBytes(`${id.padEnd(20)} ${summary}`, PANEL_ROW_MAX));
  return `${fitBytes(rows.join('\n'), CUSTOMIZE_BUDGETS.sourceList - 1)}\n`;
}

export function limitsCatalog(): LimitsCatalog {
  const l = LAYOUT_LIMITS;
  return {
    panels: l.MAX_PANELS,
    depth: l.MAX_DEPTH,
    visibleTerminals: l.MAX_VISIBLE_TERMINALS,
    splitChildren: l.MAX_SPLIT_CHILDREN,
    tabItems: l.MAX_TAB_ITEMS,
    px: { min: l.MIN_PX, max: l.MAX_PX },
    weightMax: l.MAX_WEIGHT,
    layoutBytes: l.LAYOUT_MAX_BYTES,
    panelConfigBytes: l.CONFIG_MAX_BYTES,
    notesBytes: l.NOTES_MAX_BYTES,
    layoutFiles: l.MAX_LAYOUT_FILES,
    requestChars: l.REQUEST_MAX_CHARS,
    assumptions: l.ASSUMPTIONS_MAX,
    assumptionChars: l.ASSUMPTION_MAX_CHARS,
    opsPerRequest: l.MAX_OPS_PER_BATCH,
    opsBytes: l.OPS_BODY_MAX_BYTES,
    pendingProposals: l.PROPOSALS_PENDING_MAX,
    proposalTtlHours: l.PROPOSAL_TTL_MS / 3_600_000,
  };
}

export function renderLimits(limits: LimitsCatalog): string {
  const n = (value: number): string => String(value);
  return `${[
    `layout     ${n(limits.panels)} panels, depth ${n(limits.depth)}, ${n(limits.visibleTerminals)} visible terminals, ${n(limits.splitChildren)} children of a split, ${n(limits.tabItems)} tabs of a group`,
    `sizes      px ${n(limits.px.min)}..${n(limits.px.max)}, weight up to ${n(limits.weightMax)}`,
    `bytes      document ${n(limits.layoutBytes)}, config of one panel ${n(limits.panelConfigBytes)}, x- notes ${n(limits.notesBytes)}`,
    `proposal   request ${n(limits.requestChars)} characters, ${n(limits.assumptions)} assumptions of ${n(limits.assumptionChars)}, ${n(limits.opsPerRequest)} ops in ${n(limits.opsBytes)} bytes`,
    `           ${n(limits.pendingProposals)} pending proposals, each expires after ${n(limits.proposalTtlHours)} h`,
    `files      ${n(limits.layoutFiles)} layout files; ids [a-z][a-z0-9-]`,
  ].join('\n')}\n`;
}

export function renderExampleList(entries: readonly ExampleCatalogEntry[]): string {
  if (entries.length === 0) return 'no examples installed\n';
  const rows = entries.map(({ id, kind, covers, summary }) =>
    fitBytes(`${id}  ${kind}  ${covers.join(',')}  ${summary}`, EXAMPLE_ROW_MAX),
  );
  const text = ['id  kind  covers  summary', ...rows].join('\n');
  return `${utf8ByteLength(text) < CUSTOMIZE_BUDGETS.examplesList ? text : fitBytes(text, CUSTOMIZE_BUDGETS.examplesList - 1)}\n`;
}
