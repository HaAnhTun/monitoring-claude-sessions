// The traceability guard of the tests (TC-GATE-13, design 08 section 5): docs/testing.md holds the acceptance matrix, and this
// file holds it against the test titles. Every file a row names exists; every id of a row is in a title of one of the files of
// that row; every `TC-` id in a title is in the matrix; the quarantine table is empty. A title is the first argument of `it`,
// `test`, `describe`, `test.step` or `describe...(` (the pty tests use `describePtyTests`). A declaration inside the body of a
// test is data of that test, not a test of the suite, so its title is not read.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const RUNTIME = resolve(import.meta.dirname, '..', '..');
const DOCUMENT = resolve(RUNTIME, '..', 'docs', 'testing.md');

/** `TC-<FAMILY>-<nn>`, `TC-E2E-W<n>` or `TC-LIF-<part>-<case>`. */
const ID = /TC-[A-Z0-9]+-(?:W?\d+|[a-z]+(?:-[a-z]+)*)(?![A-Za-z0-9])/g;

const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'coverage', 'test-results', 'playwright-report', '.dev']);

/**
 * Families whose features are still being built: an id of theirs may be in a title before it is in the matrix. A reviewed list:
 * the package that finishes a family adds its rows to the matrix and deletes its entry here, and the list ends up empty.
 */
const PENDING_FAMILIES: readonly { family: string; from?: number; to?: number }[] = [
  { family: 'AUDSEC' },
  { family: 'AUDUX' },
  { family: 'AUDREQ' },
  { family: 'RST' },
  { family: 'CTL' },
  { family: 'SEC', from: 70, to: 99 },
  { family: 'UI', from: 70 },
  { family: 'PTY', from: 70, to: 73 },
  { family: 'E2E', from: 70, to: 70 },
];

interface Row {
  readonly name: string;
  readonly ids: readonly string[];
  readonly files: readonly string[];
}

/** Whether an id may be missing from the matrix (see {@link PENDING_FAMILIES}). */
function isPending(id: string): boolean {
  const [, family = '', rest = ''] = /^TC-([A-Z0-9]+)-(.+)$/.exec(id) ?? [];
  return PENDING_FAMILIES.some((entry) => {
    if (entry.family !== family) return false;
    if (entry.from === undefined) return true;
    const number = /^\d+$/.test(rest) ? Number(rest) : Number.NaN;
    return number >= entry.from && number <= (entry.to ?? Number.POSITIVE_INFINITY);
  });
}

/** The lines of one `## ` section of a Markdown text, or a failure that names the missing heading. */
function section(markdown: string, heading: string): string[] {
  const lines = markdown.split('\n');
  const start = lines.indexOf(`## ${heading}`);
  if (start < 0) throw new Error(`docs/testing.md has no "## ${heading}" section`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

/** The data rows of the tables of some lines: the cells, without the header and the separator. */
function tableRows(lines: readonly string[]): string[][] {
  const rows = lines
    .filter((line) => line.startsWith('|'))
    .map((line) =>
      line
        .slice(1, line.lastIndexOf('|'))
        .split('|')
        .map((cell) => cell.trim()),
    );
  const isSeparator = (cells: readonly string[] | undefined): boolean =>
    cells?.every((cell) => /^:?-+:?$/.test(cell)) === true;
  return rows.filter((cells, index) => !isSeparator(cells) && !isSeparator(rows[index + 1]));
}

/** The rows of the acceptance matrix: `| Row | Requirement | Proving ids | Files |`. */
function parseMatrix(markdown: string): Row[] {
  return tableRows(section(markdown, 'Acceptance matrix')).map((cells) => {
    const [name = '', , idCell = '', fileCell = ''] = cells;
    if (cells.length !== 4) throw new Error(`matrix row ${name}: expected 4 cells, found ${String(cells.length)}`);
    const ids = idCell === '' ? [] : idCell.split(',').map((token) => token.trim());
    for (const id of ids) {
      // a shortened list ("TC-UI-01, 02") would drop ids without a word
      if (id.match(ID)?.[0] !== id) throw new Error(`matrix row ${name}: "${id}" is not a whole test id`);
    }
    const files = [...fileCell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
    if (files.length === 0) throw new Error(`matrix row ${name}: no file`);
    return { name, ids, files };
  });
}

/** The leftmost name of a callee: `it` of `it.each(table)`, `test` of `test.step`. */
function chainOf(expression: ts.Expression): string[] {
  if (ts.isIdentifier(expression)) return [expression.text];
  if (ts.isPropertyAccessExpression(expression)) return [...chainOf(expression.expression), expression.name.text];
  if (ts.isCallExpression(expression)) return chainOf(expression.expression);
  if (ts.isTaggedTemplateExpression(expression)) return chainOf(expression.tag);
  return [];
}

/** The ids in the test titles of one source file. */
function titleIds(source: string, fileName: string): Set<string> {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const found = new Set<string>();
  const visit = (node: ts.Node, inTest: boolean): void => {
    let entersTest = false;
    if (ts.isCallExpression(node)) {
      const [root = '', ...members] = chainOf(node.expression);
      const title = node.arguments[0];
      const isStep = root === 'test' && members.includes('step');
      if (/^(?:it|test|describe(?:[A-Z]\w*)?)$/.test(root) && title !== undefined) {
        const isText = ts.isStringLiteralLike(title) || ts.isTemplateExpression(title) || ts.isBinaryExpression(title);
        if (isText && (!inTest || isStep)) {
          for (const id of title.getText(file).match(ID) ?? []) found.add(id);
        }
        entersTest = (root === 'it' || root === 'test') && !members.includes('describe');
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, inTest || entersTest);
    });
  };
  visit(file, false);
  return found;
}

/** Every test file below a folder, relative to `runtime/` with forward slashes. */
function testFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return SKIPPED_FOLDERS.has(entry.name) ? [] : testFiles(path);
    return /\.(?:test|spec)\.tsx?$/.test(entry.name) ? [relative(RUNTIME, path).split(sep).join('/')] : [];
  });
}

/** What is wrong between a matrix and the titles of the test files; `exists` says whether a listed file is there. */
function problemsOf(
  rows: readonly Row[],
  titles: ReadonlyMap<string, ReadonlySet<string>>,
  exists: (file: string) => boolean,
): string[] {
  const problems: string[] = [];
  const listed = new Set<string>();
  for (const row of rows) {
    for (const file of row.files) {
      if (!exists(file)) problems.push(`row ${row.name}: the file ${file} does not exist`);
    }
    for (const id of row.ids) {
      listed.add(id);
      if (!row.files.some((file) => titles.get(file)?.has(id) === true)) {
        problems.push(`row ${row.name}: ${id} is in no test title of the files of the row`);
      }
    }
  }
  for (const [file, ids] of titles) {
    for (const id of ids) {
      if (!listed.has(id) && !isPending(id)) problems.push(`${id} (a title in ${file}) is not in the matrix`);
    }
  }
  return problems;
}

const markdown = (): string => readFileSync(DOCUMENT, 'utf8').replaceAll('\r\n', '\n');

describe('TC-GATE-13 the acceptance matrix of docs/testing.md and the test titles', () => {
  it('names only files that exist and ids that their titles hold, and every id of a title is in the matrix', () => {
    const rows = parseMatrix(markdown());
    expect(rows.length).toBeGreaterThan(40);
    expect(new Set(rows.map((row) => row.name)).size, 'a row name is used twice').toBe(rows.length);

    const titles = new Map<string, Set<string>>();
    for (const file of [...testFiles(join(RUNTIME, 'packages')), ...testFiles(join(RUNTIME, 'tests'))]) {
      const source = readFileSync(join(RUNTIME, file), 'utf8');
      if (source.includes('TC-')) titles.set(file, titleIds(source, file));
    }

    expect(problemsOf(rows, titles, (file) => existsSync(join(RUNTIME, file)))).toEqual([]);
  });

  it('has an empty quarantine table', () => {
    const lines = section(markdown(), 'Quarantine');
    expect(
      lines.filter((line) => line.startsWith('|')),
      'the header and the separator of the table',
    ).toHaveLength(2);
  });

  it('reports a missing file, a missing id and an id that no row lists, each by name', () => {
    const rows: Row[] = [{ name: 'R-1', ids: ['TC-UI-01', 'TC-UI-02'], files: ['a.test.ts', 'gone.test.ts'] }];
    const titles = new Map([['a.test.ts', new Set(['TC-UI-01', 'TC-WS-99'])]]);

    expect(problemsOf(rows, titles, (file) => file === 'a.test.ts')).toEqual([
      'row R-1: the file gone.test.ts does not exist',
      'row R-1: TC-UI-02 is in no test title of the files of the row',
      'TC-WS-99 (a title in a.test.ts) is not in the matrix',
    ]);
  });

  it('accepts an unlisted id only in a pending family and range', () => {
    const pending = ['TC-AUDSEC-99', 'TC-CTL-3', 'TC-SEC-70', 'TC-SEC-99', 'TC-UI-70', 'TC-UI-120', 'TC-PTY-73'];
    const required = ['TC-SEC-69', 'TC-SEC-100', 'TC-UI-69', 'TC-PTY-74', 'TC-E2E-71', 'TC-E2E-W2', 'TC-WS-70'];
    // the families of the first release: a new id of theirs needs its row at once
    const released = ['TC-ATT-99', 'TC-EVW-99', 'TC-STALE-99', 'TC-ERGO-99', 'TC-SPN-99'];

    expect(pending.filter((id) => !isPending(id))).toEqual([]);
    expect([...required, ...released].filter(isPending)).toEqual([]);
  });

  it('reads the titles of tests, suites and steps, and not the declarations inside a test', () => {
    const source = [
      "describe('TC-UNIT-01 a suite', () => {",
      "  it.each([1])('TC-LIF-browser-order row %s', () => {",
      "    describePtyTests('TC-UNIT-02 a fixture', body);",
      '  });',
      "  test('TC-E2E-01..13 a flow', async () => {",
      "    await test.step('TC-E2E-W2 a step', async () => undefined);",
      '  });',
      '  // TC-UNIT-03 in a comment',
      '});',
      "describePtyTests(`TC-SEC-31 ${'x'}`, () => {});",
    ].join('\n');

    expect([...titleIds(source, 'probe.test.ts')].sort()).toEqual([
      'TC-E2E-01',
      'TC-E2E-W2',
      'TC-LIF-browser-order',
      'TC-SEC-31',
      'TC-UNIT-01',
    ]);
  });

  it('refuses a shortened list of ids', () => {
    const table = ['## Acceptance matrix', '', '| Row | R | Ids | Files |', '| - | - | - | - |'];
    const text = [...table, '| X | y | TC-UI-01, 02 | `a.test.ts` |'].join('\n');

    expect(() => parseMatrix(text)).toThrow('"02" is not a whole test id');
  });
});
