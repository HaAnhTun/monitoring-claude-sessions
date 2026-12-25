// CAW-143 (ADR 0131, 0132): the documents a person reads about data panels. The page is held against the real source
// tables, limits and config validator, the instruction file against the row for a new source, and every row of the
// requirement page against the titles of the tests it names.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_LIMITS, DATA_SOURCES, DATA_SOURCE_IDS, validateDataPanelConfig } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { REPO } from './tracked-files.ts';

const RUNTIME = join(REPO, 'runtime');
const read = (path: string): string => readFileSync(join(REPO, path), 'utf8').replaceAll('\r\n', '\n');

/** The cells of the table rows of a text whose first cell matches `first`. */
function rowsOf(text: string, first: RegExp): string[][] {
  return text
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) =>
      line
        .slice(1, line.lastIndexOf('|'))
        .split('|')
        .map((cell) => cell.trim()),
    )
    .filter((cells) => first.test(cells[0] ?? ''));
}

const codeSpans = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');

describe('DP-18 the page about data panels matches the contracts', () => {
  const page = (): string => read('docs/data-panels.md');

  it('has one row for each source, in order, with its class and its row cap', () => {
    const rows = rowsOf(page(), new RegExp(`^\`(?:${DATA_SOURCE_IDS.join('|')})\`$`));
    expect(rows.map((cells) => cells.slice(0, 3))).toEqual(
      DATA_SOURCE_IDS.map((id) => {
        const { dataClass, collection } = DATA_SOURCES[id];
        return [`\`${id}\``, dataClass, collection === null ? 'none' : String(collection.maxRows)];
      }),
    );
  });

  it('states the limits of a panel', () => {
    const text = page().replaceAll(/\s+/g, ' ');
    const { refreshMinSeconds, refreshDefaultSeconds, refreshMaxSeconds, columnsMax, tilesMax, sourceConcurrency } =
      DATA_LIMITS;
    expect(text).toContain(
      `${String(refreshMinSeconds)} to ${String(refreshMaxSeconds)} seconds, ${String(refreshDefaultSeconds)} by default`,
    );
    expect(text).toContain(`at most ${String(columnsMax)} columns`);
    expect(text).toContain(`at most ${String(tilesMax)} tiles`);
    expect(text).toContain(`At most ${String(sourceConcurrency)} requests`);
  });

  it('shows an example config that validates with no finding', () => {
    const fences = [...page().matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');
    expect(fences).toHaveLength(1);
    const { findings, config } = validateDataPanelConfig(JSON.parse(fences[0] ?? ''));
    expect(findings).toEqual([]);
    expect(config).not.toBeNull();
  });

  it('writes the trigger of each thing that is left for later', () => {
    const text = page().replaceAll(/\s+/g, ' ');
    expect(text).toContain('caw.mod/1');
    expect(text).toContain('a real need to share panels');
    expect(text).toContain('keep-alive pool');
    expect(text).toContain('lost scrollback');
  });

  it('is reached from the entry page of the customization, the two READMEs and the instruction file', () => {
    expect(read('docs/customization.md')).toContain('](data-panels.md)');
    expect(read('docs/customization.md')).toContain('](customization-requirements.md)');
    for (const path of ['README.md', 'README.vi.md']) expect(read(path), path).toContain('](docs/data-panels.md)');
    expect(read('CLAUDE.md')).toContain('`docs/data-panels.md`');
  });
});

describe('DP-19 the instruction file says what a new data source takes', () => {
  it('names the table, the drift test, the endpoint map and the security review, and each path is there', () => {
    const rows = read('CLAUDE.md')
      .split(/\n(?=- )/)
      .filter((block) => block.startsWith('- **A new data source'));
    expect(rows).toHaveLength(1);
    const row = (rows[0] ?? '').split('\n\n')[0]?.replaceAll(/\s+/g, ' ') ?? '';
    const paths = codeSpans(row).filter((span) => span.includes('/'));
    for (const path of [
      'shared/src/layout/data/sources/',
      'shared/src/layout/data/sources-drift.test.ts',
      'web/src/layout-host/data/source-endpoints.ts',
      'server/test/data-panels-adversarial.int.test.ts',
      'docs/data-panels.md',
    ]) {
      expect(paths, path).toContain(path);
    }
    for (const path of paths) {
      const at = path.startsWith('docs/') ? join(REPO, path) : join(RUNTIME, 'packages', path);
      expect(existsSync(at), path).toBe(true);
    }
    expect(row).toContain('security review');
  });
});

describe('DP-20 the requirement rows of the data panels', () => {
  const rows = (): string[][] => rowsOf(read('docs/customization-requirements.md'), /^DPR-\d\d$/);

  it('cover the invariants of a data panel', () => {
    const text = rows()
      .map((cells) => cells[1] ?? '')
      .join('\n');
    for (const words of ['open `GET` route', 'default deny', 'names no session', 'drawn as text']) {
      expect(text, words).toContain(words);
    }
  });

  it('name for each row test ids that are in the titles of the files of that row', () => {
    const found = rows();
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((cells) => cells[0])).size).toBe(found.length);
    for (const cells of found) {
      const [row = '', , idCell = '', fileCell = ''] = cells;
      expect(cells, row).toHaveLength(4);
      const ids = idCell.split(',').map((id) => id.trim());
      const files = codeSpans(fileCell);
      expect(files.length, row).toBeGreaterThan(0);
      const sources = files.map((file) => {
        expect(existsSync(join(REPO, file)), `${row}: ${file}`).toBe(true);
        return read(file);
      });
      for (const id of ids) {
        expect(id, row).toMatch(/^(?:DP|AUD)-\d\d[a-z]?$/);
        const title = new RegExp(`['"\`]${id}(?![0-9A-Za-z])`);
        expect(
          sources.some((source) => title.test(source)),
          `${row}: ${id} is in no title of its files`,
        ).toBe(true);
      }
      // a file that proves nothing of the row is a stale reference
      for (const [index, source] of sources.entries()) {
        const proves = ids.some((id) => new RegExp(`['"\`]${id}(?![0-9A-Za-z])`).test(source));
        expect(proves, `${row}: ${files[index] ?? ''}`).toBe(true);
      }
    }
  });
});
