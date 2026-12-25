// The documents of the layout system (ADR 0049, 0133): the user and host documents exist and keep their form, the files a
// contributor reads say where a new panel and a new layout op go, and docs/customization-requirements.md has one row for every
// invariant, roadmap package and brief request, with a proof that exists. The keys of the rows are written here: a row cannot
// disappear without a change of this file.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const RUNTIME = resolve(import.meta.dirname, '..', '..');
const REPO = resolve(RUNTIME, '..');

const read = (path: string): string => readFileSync(join(REPO, path), 'utf8').replaceAll('\r\n', '\n');

const DOCUMENTS = ['docs/customization.md', 'docs/layout-host.md', 'docs/customization-requirements.md'];
const NAMING = 'docs/decisions/0133-layout-and-workspace-naming.md';
const REQUIREMENTS = 'docs/customization-requirements.md';
const HOST_DOC_MAX_LINES = 250;

const INVARIANTS = ['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7', 'I8'];
const PACKAGES = [
  'M0 LAY-00',
  'M0 LAY-01',
  'M1 LAY-02',
  'M1 LAY-03',
  'M2 LAY-04',
  'M2 LAY-05',
  'M2 LAY-06',
  'M3 LAY-07',
  'M3 LAY-08',
  'M4 LAY-09',
  'M5 LAY-10',
  'M5 LAY-11',
];
const REQUESTS = ['Request 1', 'Requests 2, 5', 'Requests 3, 6', 'Requests 4, 7'];
const ITEMS = [...PACKAGES, ...INVARIANTS, ...REQUESTS];

const HEADER = ['Item', 'Requirement', 'Status', 'Proof', 'Files', 'Note'];
const STATUSES = ['proven', 'partial', 'pending'];
/** The test ids of the layout system; `AUD` numbers repeat between files, so a row always names its files. */
const ID = /\b(?:LAY-L\d[a-z]|LH-\d+|DP-\d+[a-z]?|AUD-\d+)(?![A-Za-z0-9])/g;
const SKIPPED = /\b(?:it|test|describe)\.(?:skip|todo|only|fixme)\b/;

interface Row {
  readonly item: string;
  readonly requirement: string;
  readonly status: string;
  readonly ids: readonly string[];
  readonly titles: readonly string[];
  readonly files: readonly string[];
  readonly note: string;
}

/** The data rows of every table whose header starts with `header`. */
function tablesWith(markdown: string, header: readonly string[]): string[][] {
  const found: string[][] = [];
  let inside = false;
  for (const line of markdown.split('\n')) {
    const cells = line.startsWith('|')
      ? line
          .slice(1, line.lastIndexOf('|'))
          .split('|')
          .map((cell) => cell.trim())
      : null;
    if (cells === null) inside = false;
    else if (header.every((name, index) => cells[index] === name) && cells.length === header.length) inside = true;
    else if (inside && !cells.every((cell) => /^:?-+:?$/.test(cell))) found.push(cells);
  }
  return found;
}

/** A proof cell is a list of test ids and of whole test titles in double quotes. */
function parseRows(markdown: string): Row[] {
  return tablesWith(markdown, HEADER).map((cells) => {
    const [item = '', requirement = '', status = '', proof = '', files = '', note = ''] = cells;
    if (cells.length !== HEADER.length) throw new Error(`row ${item}: expected ${String(HEADER.length)} cells`);
    const titles = [...proof.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '');
    const rest = proof.replace(/"[^"]+"/g, '');
    const ids = rest.match(ID) ?? [];
    const unread = rest.replace(ID, '').replace(/[\s,]/g, '');
    if (unread !== '') throw new Error(`row ${item}: "${unread}" is neither a test id nor a quoted title`);
    const named = [...files.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
    return { item, requirement, status, ids, titles, files: named, note };
  });
}

/** The titles of the tests and suites of a file: the text of a literal, the source of a template. */
function titlesOf(source: string, fileName: string): string[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const titles: string[] = [];
  const rootOf = (expression: ts.Expression): string => {
    if (ts.isIdentifier(expression)) return expression.text;
    if (ts.isPropertyAccessExpression(expression) || ts.isCallExpression(expression)) {
      return rootOf(expression.expression);
    }
    return '';
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /^(?:it|test|describe|describePtyTests)$/.test(rootOf(node.expression))) {
      const [title] = node.arguments;
      if (title !== undefined && ts.isStringLiteralLike(title)) titles.push(title.text);
      else if (title !== undefined && ts.isTemplateExpression(title)) titles.push(title.getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return titles;
}

/** What the rows get wrong about their proofs; `source` answers `null` for a file that does not exist. */
function proofProblems(rows: readonly Row[], source: (file: string) => string | null): string[] {
  const problems: string[] = [];
  for (const row of rows) {
    const fail = (what: string): void => {
      problems.push(`row ${row.item}: ${what}`);
    };
    if (row.ids.length + row.titles.length === 0) fail('no proof');
    const titles: string[] = [];
    for (const file of row.files) {
      const text = source(file);
      if (text === null) {
        fail(`the file ${file} does not exist`);
        continue;
      }
      if (SKIPPED.test(text)) fail(`${file} skips or focuses a test`);
      titles.push(...titlesOf(text, file));
    }
    const inTitles = new Set(titles.flatMap((title) => title.match(ID) ?? []));
    for (const id of row.ids) if (!inTitles.has(id)) fail(`${id} is in no test title of the files of the row`);
    for (const title of row.titles) {
      if (!titles.includes(title)) fail(`no test of the files is titled "${title}"`);
    }
  }
  return problems;
}

const sourceOf = (file: string): string | null =>
  existsSync(join(RUNTIME, file)) ? readFileSync(join(RUNTIME, file), 'utf8').replaceAll('\r\n', '\n') : null;
const requirements = (): Row[] => parseRows(read(REQUIREMENTS));

describe('the documents of the layout system', () => {
  it('are there, each in the form of a technical document', () => {
    for (const path of DOCUMENTS) {
      const text = read(path);
      expect(text, path).toContain('\nApplies to:');
      expect(text, path).toContain('\nRead next:');
      expect(text.match(/^## .*$/gm)?.at(-1), path).toBe('## Invariants');
    }
    expect(read(NAMING)).toMatch(/^Status: Accepted/m);
  });

  it('keeps the document of the layout host short', () => {
    expect(read('docs/layout-host.md').trimEnd().split('\n').length).toBeLessThanOrEqual(HOST_DOC_MAX_LINES);
  });

  it('are linked from both READMEs', () => {
    for (const readme of ['README.md', 'README.vi.md']) {
      expect(read(readme), readme).toContain('(docs/customization.md)');
    }
  });

  it('tells a contributor where a new panel and a new layout op go', () => {
    for (const path of ['CLAUDE.md', 'docs/architecture.md']) {
      const text = read(path);
      expect(text, path).toContain('panels-registry');
      expect(text, path).toMatch(/new panel/i);
      expect(text, path).toMatch(/new layout op/i);
    }
  });

  it('name the four test families, the developer commands and every one of them exists', () => {
    const families = read('docs/testing.md');
    for (const family of ['LAY', 'LH', 'DP', 'AUD']) expect(families).toContain(`| \`${family}\``);
    const development = read('docs/development.md');
    const scripts = Object.keys(
      (JSON.parse(read('runtime/package.json')) as { scripts: Record<string, string> }).scripts,
    );
    for (const script of ['panels', 'panels:check', 'customize:check', 'evals:paper', 'evals:live']) {
      expect(scripts).toContain(script);
      expect(development).toContain(`npm run ${script}`);
    }
  });

  it('say that approval is consent and not a boundary, and what a cold start trusts', () => {
    const security = read('docs/security.md').replaceAll(/\s+/g, ' ');
    expect(security).toContain('Approval is consent, not a boundary');
    expect(security).toContain('authenticate the browser, not a script');
    expect(security).toMatch(/cold start trusts the files/);
  });

  it('amend the records that the layout system changes', () => {
    const status = (name: string): string => {
      const text = read(`docs/decisions/${name}`);
      return text.slice(text.indexOf('\nStatus:'), text.indexOf('\n## ')).replaceAll('\n', ' ');
    };
    expect(status('0079-monitor-read-only-terminal-active.md')).toMatch(/0123/);
    expect(status('0084-terminal-write-surface.md')).toMatch(/0123/);
    expect(status('0096-workspace-route-and-layout.md')).toMatch(/0126/);
  });
});

describe('the requirements of the layout system', () => {
  it('has one row for every invariant, roadmap package and brief request', () => {
    expect(
      requirements()
        .map((row) => row.item)
        .sort(),
    ).toEqual([...ITEMS].sort());
    for (const row of requirements()) {
      expect(row.requirement, row.item).not.toBe('');
      expect(STATUSES, row.item).toContain(row.status);
    }
  });

  it('proves every row with ids and titles that stand in the test files of the row', () => {
    expect(proofProblems(requirements(), sourceOf)).toEqual([]);
  });

  it('proves every invariant with a test id', () => {
    for (const row of requirements().filter((one) => INVARIANTS.includes(one.item))) {
      expect(row.ids.length, row.item).toBeGreaterThan(0);
    }
  });

  it('says in the note of a row that is not proven what is open', () => {
    for (const row of requirements()) if (row.status !== 'proven') expect(row.note, row.item).not.toBe('');
  });

  it('calls no row proven that needs the model baseline while the audit has it pending', () => {
    if (!read('docs/design/layout-agent-audit.md').includes('the model baseline is pending')) return;
    for (const row of requirements().filter((one) => [...REQUESTS, 'M5 LAY-10'].includes(one.item))) {
      expect(row.status, row.item).not.toBe('proven');
      expect(row.note, row.item).toMatch(/pending/);
    }
  });

  it('repeats item, requirement and status in docs/requirements-audit.md', () => {
    const repeated = tablesWith(read('docs/requirements-audit.md'), ['Item', 'Requirement', 'Status']);
    expect(repeated).toEqual(requirements().map((row) => [row.item, row.requirement, row.status]));
  });

  it('reports a missing file, a skipped test and a proof that no title holds, each by name', () => {
    const rows = parseRows(
      [
        '| Item | Requirement | Status | Proof | Files | Note |',
        '|---|---|---|---|---|---|',
        '| I1 | a | proven | LH-1, AUD-2, "kept", "gone" | `a.test.ts`, `gone.test.ts` | |',
        '| I2 | b | proven | | `s.test.ts` | |',
      ].join('\n'),
    );
    const files: Record<string, string> = {
      'a.test.ts': "describe('LH-1 x', () => { it('kept', () => {}); }); // AUD-2 only in a comment",
      's.test.ts': "it.skip('y', () => {});",
    };

    expect(proofProblems(rows, (file) => files[file] ?? null)).toEqual([
      'row I1: the file gone.test.ts does not exist',
      'row I1: AUD-2 is in no test title of the files of the row',
      'row I1: no test of the files is titled "gone"',
      'row I2: no proof',
      'row I2: s.test.ts skips or focuses a test',
    ]);
    expect(() =>
      parseRows(`| ${HEADER.join(' | ')} |\n|---|---|---|---|---|---|\n| I1 | a | proven | step M1 | | |`),
    ).toThrow(/neither/);
  });
});
