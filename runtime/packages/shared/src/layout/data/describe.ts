// The printed forms of the source catalogue and the plain words for one panel (ADR 0131): what a person or an agent reads
// before a panel is applied. Everything that comes from a config is cleaned and clipped.
import { sanitizeCellText } from '../safe-text.ts';
import type { DataPanelConfig, DataQueryValue, DataView, DataViewKind } from './config.ts';
import {
  DATA_SOURCE_IDS,
  EXCLUDED_QUERY_KEYS,
  type DataClass,
  type DataFieldDefinition,
  type DataSourceId,
  type QueryRule,
} from './source-types.ts';
import { DATA_SOURCES } from './sources/index.ts';

const CLASS_WORDS: Readonly<Record<DataClass, string>> = {
  D1: 'D1: counts, states, tokens and times, no free text',
  D2: 'D2: may carry prompt text',
};

/** Longest query value a description repeats. */
const QUERY_VALUE_CHARS = 40;

/** The list of the sources, one line each. */
export function describeSources(): string {
  const lines = DATA_SOURCE_IDS.map((id) => {
    const { dataClass, about } = DATA_SOURCES[id];
    return `${id} (${dataClass}): ${about}`;
  });
  return [
    'Sources of a caw.data panel (read only; D2 may carry prompt text):',
    ...lines,
    `No source takes these query keys: ${EXCLUDED_QUERY_KEYS.join(', ')}.`,
    'Views: table, list, stats.',
  ].join('\n');
}

function ruleText(rule: QueryRule): string {
  switch (rule.type) {
    case 'enum':
      return rule.values.join('|');
    case 'list':
      return `list of ${rule.values.join('|')}`;
    case 'int': {
      const fallback = rule.default === undefined ? '' : `, default ${String(rule.default)}`;
      return `int ${String(rule.min)} to ${String(rule.max)}${fallback}`;
    }
    case 'flag':
      return 'true or false';
    case 'text':
      return `text of ${String(rule.min)} to ${String(rule.max)} characters`;
    case 'ids':
      return `up to ${String(rule.max)} model ids`;
  }
}

/** Fields of one kind on one line, an enum with its values on a line of its own. */
function fieldLines(list: readonly DataFieldDefinition[]): string[] {
  const groups = new Map<string, string[]>();
  for (const { path, kind, nullable, values, linkSession } of list) {
    const marks = `${nullable ? '?' : ''}${linkSession === true ? ' (session link)' : ''}`;
    const label = kind === 'enum' ? `enum ${(values ?? []).join('|')}` : kind;
    const paths = groups.get(label) ?? [];
    paths.push(`${path}${marks}`);
    groups.set(label, paths);
  }
  return [...groups].map(([label, paths]) => `  ${paths.join(', ')}: ${label}`);
}

/** One source: its route, class, query keys and flattened field paths. A `?` marks a field that can be empty. */
export function describeSource(id: DataSourceId): string {
  const { routeId, dataClass, about, collection, rootFields, query } = DATA_SOURCES[id];
  const rows =
    collection === null
      ? 'rows: none'
      : `rows: ${collection.path}, key ${collection.rowKey}, at most ${String(collection.maxRows)}`;
  const keys = Object.entries(query).map(([key, rule]) => `  ${key}: ${ruleText(rule)}`);
  return [
    `${id} (${CLASS_WORDS[dataClass]}), route ${routeId}`,
    about,
    rows,
    keys.length === 0 ? 'query: none' : 'query:',
    ...keys,
    ...(collection === null ? [] : ['row fields (? can be empty):', ...fieldLines(collection.fields)]),
    ...(rootFields.length === 0 ? [] : ['fields of the response (? can be empty):', ...fieldLines(rootFields)]),
  ].join('\n');
}

/** The fields a view shows or counts, each once, in the order it names them. */
function fieldsOf(view: DataView): string[] {
  const found = new Set<string>();
  const cellsOf = view.kind === 'table' ? view.columns : [];
  const slots = view.kind === 'list' ? [view.primary, view.secondary, view.meta, view.badge] : [];
  for (const shown of [...cellsOf, ...slots]) {
    if (shown === undefined) continue;
    found.add(shown.field);
    if (shown.link !== undefined) found.add(shown.link.session);
  }
  for (const tile of view.kind === 'stats' ? view.tiles : []) {
    if ('field' in tile.value) found.add(tile.value.field);
    if (tile.where !== undefined) found.add(tile.where.field);
  }
  return [...found];
}

function queryWords(key: string, value: DataQueryValue): string {
  const text = typeof value === 'object' ? value.join(',') : String(value);
  return `${key}=${sanitizeCellText(text, QUERY_VALUE_CHARS)}`;
}

const VIEW_WORDS: Readonly<Record<DataViewKind, string>> = {
  table: 'a table of',
  list: 'a list of',
  stats: 'figures over',
};

export interface DataPanelDescription {
  readonly source: DataSourceId;
  readonly dataClass: DataClass;
  readonly refreshSeconds: number;
  readonly view: DataViewKind;
  /** The fields the view reads; empty when its figures only count rows. */
  readonly fields: readonly string[];
  /** `key=value` for each query key the panel sends. */
  readonly query: readonly string[];
  /** The same as one English paragraph; a translated surface builds its own from the facts above. */
  readonly text: string;
}

/** What a panel reads, how sensitive it is and how often it asks. */
export function describeDataPanel(config: DataPanelConfig): DataPanelDescription {
  const { source, view, refreshSeconds } = config;
  const { title, dataClass } = DATA_SOURCES[source];
  const fields = fieldsOf(view);
  // a flag set to false is never sent (`toQuery`), so naming it would claim a restriction that is not there
  const query = Object.entries(config.query)
    .filter(([, value]) => value !== false)
    .map(([key, value]) => queryWords(key, value));
  const shown = fields.length === 0 ? 'the number of rows' : `${VIEW_WORDS[view.kind]} ${fields.join(', ')}`;
  const text = [
    `Reads ${title} (${CLASS_WORDS[dataClass]}) every ${String(refreshSeconds)} seconds.`,
    `Shows ${shown}.`,
    ...(query.length === 0 ? [] : [`Asks only for ${query.join(', ')}.`]),
  ].join(' ');
  return { source, dataClass, refreshSeconds, view: view.kind, fields, query, text };
}
