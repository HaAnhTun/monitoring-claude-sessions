// The one place where the customization code reads the data sources of the data panels (ADR 0128, 0131): their list, their
// printed forms and what the guide section about data panels generates from the contracts.
import { describeSource, describeSources } from '../layout/data/describe.ts';
import { EXAMPLE_DATA_PANELS } from '../layout/data/examples.ts';
import { DATA_LIMITS } from '../layout/data/limits.ts';
import { DATA_SOURCE_IDS, type DataSourceId } from '../layout/data/source-types.ts';
import { DATA_SOURCES as SOURCE_TABLES } from '../layout/data/sources/index.ts';

export interface SourceCatalogEntry {
  readonly id: string;
  readonly summary: string;
}

export interface DataSourcesPort {
  readonly installed: boolean;
  list(): readonly SourceCatalogEntry[];
  /** The list as printed text. */
  overview(): string;
  /** The query keys and fields of one source, as printed text; `null` for an id that is no source. */
  detail(id: string): string | null;
}

const isSource = (id: string): id is DataSourceId => DATA_SOURCE_IDS.some((one) => one === id);

export const DATA_SOURCES: DataSourcesPort = {
  installed: true,
  list: () =>
    DATA_SOURCE_IDS.map((id) => {
      const { dataClass, about } = SOURCE_TABLES[id];
      return { id, summary: `${dataClass}: ${about}` };
    }),
  overview: describeSources,
  detail: (id) => (isSource(id) ? describeSource(id) : null),
};

/** What the guide section says about the sources and the limits of a data panel. */
export const DATA_PANEL_FACTS = {
  sources: DATA_SOURCE_IDS.join(', '),
  refresh: `default ${String(DATA_LIMITS.refreshDefaultSeconds)}, from ${String(DATA_LIMITS.refreshMinSeconds)} to ${String(DATA_LIMITS.refreshMaxSeconds)}`,
  columns: String(DATA_LIMITS.columnsMax),
  tiles: String(DATA_LIMITS.tilesMax),
} as const;

/** The longest line a printed example keeps whole. */
const LINE_MAX = 110;

/** JSON with every value that fits its line on that line. */
function jsonLines(value: unknown, indent: string, label: string): string[] {
  const whole = `${indent}${label}${JSON.stringify(value)}`;
  if (whole.length <= LINE_MAX || typeof value !== 'object' || value === null) return [whole];
  const list = Array.isArray(value);
  const entries = Object.entries(value);
  const inner = entries.flatMap(([key, child], index) => {
    const lines = jsonLines(child, `${indent} `, list ? '' : `${JSON.stringify(key)}:`);
    if (index < entries.length - 1) lines.push(`${lines.pop() ?? ''},`);
    return lines;
  });
  return [`${indent}${label}${list ? '[' : '{'}`, ...inner, `${indent}${list ? ']' : '}'}`];
}

/** The example the guide section prints: the table of the active agents. */
export function exampleDataPanel(): { readonly title: string; readonly lines: readonly string[] } {
  const found = EXAMPLE_DATA_PANELS.find((example) => example.id === 'agents-table');
  if (found === undefined) throw new Error('there is no example data panel agents-table');
  return { title: 'a table of the active agents', lines: jsonLines(found.config, '', '') };
}
