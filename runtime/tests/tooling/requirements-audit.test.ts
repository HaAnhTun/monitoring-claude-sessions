// The requirements audit of the first release (TC-AUDREQ-01): docs/requirements-audit.md has one row per requirement, and
// each row names a proof that exists. A proof is a test id that is in the acceptance matrix of docs/testing.md and in the title
// of a test of one of the files of the row, or a step of docs/manual-acceptance.md. No referenced file may skip, postpone or
// focus a test. The keys of the requirements are written here, not read from anywhere: a row cannot disappear, and a
// requirement cannot be moved out of the proven ones, without a change of this file.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const RUNTIME = resolve(import.meta.dirname, '..', '..');
const DOCS = resolve(RUNTIME, '..', 'docs');

/** The acceptance lines of the product specification: one key each. */
const SPEC_KEYS = [
  'start-url',
  'sidebar-projects',
  'new-session',
  'typing-resize-copy',
  'replay',
  'kill-confirmation',
  'list-follows',
  'row-state-tokens',
  'resume',
  'refused-without-code',
  'host-origin',
  'no-secret-in-logs',
  'stop-restart-guard',
  'stop-warning',
  'themes',
  'monospace',
  'two-languages',
  'responsive',
  'accessible',
  'existing-pages-commands',
  'existing-gates',
  'tests-real-terminal',
  'tests-socket-security',
  'tests-ui',
  'tests-browser',
  'documents',
  'skill-optional-integration',
  'rename-last',
  'clean-gate',
  'push-main',
];

/** The decisions of the owner that a test or a step can show (Q14 is the way of working, so it has no row). */
const DECISION_KEYS = [
  ...['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'Q10', 'Q11', 'Q12', 'Q16', 'Q17', 'Q18'],
];

/** The rules of the program that a test can pin. */
const RULE_KEYS = ['R2', 'R4', 'R6', 'R7', 'R8', 'R10', 'R11', 'R12'];

/** The features adopted for the first release, down to their scenarios, and the ones that were held back. */
const FEATURE_KEYS = [
  'attention-center.permission-scenario',
  'attention-center.finished-elsewhere',
  'attention-center.looked-at-silent',
  'attention-center.levels-by-rule',
  'attention-center.done-not-interrupted',
  'attention-center.first-load-silent',
  'attention-center.delay-and-recheck',
  'attention-center.no-repeat',
  'attention-center.priority-order',
  'attention-center.seen-model',
  'attention-center.title-and-icon',
  'attention-center.notification',
  'attention-center.scope',
  'attention-center.two-words',
  'attention-center.hidden-tab',
  'attention-center.screen-reader',
  'attention-center.tone',
  'workspace-awareness.folder-chip',
  'workspace-awareness.strip',
  'workspace-awareness.strip-selects',
  'workspace-awareness.row-titles',
  'workspace-awareness.pane-header',
  'workspace-awareness.key-n',
  'workspace-awareness.stable-order',
  'stale-state-audit.late-hooks',
  'stale-state-audit.answered-permission',
  'stale-state-audit.escape',
  'stale-state-audit.background-shell',
  'stale-state-audit.resumed-session',
  'stale-state-audit.nested-claude',
  'stale-state-audit.foreign-hook',
  'events-wait-cli.events',
  'events-wait-cli.reset-and-reconnect',
  'events-wait-cli.wait-outcomes',
  'events-wait-cli.completed-needs-proof',
  'events-wait-cli.ids-only',
  'events-wait-cli.read-only',
  'events-wait-cli.no-free-stream',
  'events-wait-cli.skill-recipe',
  'events-wait-cli.terminal-selector',
  'terminal-input-audit.shift-enter',
  'terminal-input-audit.composition',
  'terminal-input-audit.copy-other-layout',
  'terminal-input-audit.multi-line-paste',
  'terminal-input-audit.image-paste',
  'spawn-hygiene.identity-variables',
  'spawn-hygiene.session-marker',
  'spawn-hygiene.marker-is-no-authority',
  'spawn-hygiene.elevated-start',
  'session-switcher',
  'session-inspector',
  'session-restore',
  'control-grants-audit',
  'control-terminal-ops',
  'control-adversarial-suite',
];

const KEYS: readonly string[] = [...SPEC_KEYS, ...DECISION_KEYS, ...RULE_KEYS, ...FEATURE_KEYS];

/** Recorded as later work, with its trigger in the row. */
const POSTPONED: readonly string[] = [
  'skill-optional-integration',
  'rename-last',
  'push-main',
  'Q10',
  'session-switcher',
  'session-inspector',
];

/** Decided against, with the reason in the row. */
const DROPPED: readonly string[] = ['attention-center.tone', 'events-wait-cli.terminal-selector'];

/** The units of the second stage: their rows settle when that stage closes, which also deletes this list. */
const GATED_B: readonly string[] = [
  'session-restore',
  'control-grants-audit',
  'control-terminal-ops',
  'control-adversarial-suite',
];

const HEADER = ['Key', 'Requirement', 'Status', 'Proof', 'Files', 'Note'];

/** A whole test id, as in the traceability test. */
const ID = /TC-[A-Z0-9]+-(?:W?\d+|[a-z]+(?:-[a-z]+)*)(?![A-Za-z0-9])/g;

interface Row {
  readonly key: string;
  readonly requirement: string;
  readonly status: string;
  readonly ids: readonly string[];
  readonly steps: readonly string[];
  readonly files: readonly string[];
  readonly note: string;
}

interface Scan {
  /** The ids in the titles of tests and suites that run something. */
  readonly ids: ReadonlySet<string>;
  /** Every declaration that skips, postpones or focuses, or that has no body: `line: what`. */
  readonly banned: readonly string[];
}

interface Facts {
  /** `null` when the file does not exist. */
  readonly scan: (file: string) => Scan | null;
  readonly matrix: ReadonlySet<string>;
  readonly steps: ReadonlySet<string>;
}

interface Expectations {
  readonly keys: readonly string[];
  readonly postponed: readonly string[];
  readonly dropped: readonly string[];
  readonly gated: readonly string[];
}

/** The cells of a table line, or `null` for any other line. */
function cellsOf(line: string): string[] | null {
  if (!line.startsWith('|')) return null;
  return line
    .slice(1, line.lastIndexOf('|'))
    .split('|')
    .map((cell) => cell.trim());
}

/** The data rows of every table whose header is `header` (compared over its first cells). */
function tablesWith(markdown: string, header: readonly string[]): string[][] {
  const found: string[][] = [];
  let inside = false;
  for (const line of markdown.replaceAll('\r\n', '\n').split('\n')) {
    const cells = cellsOf(line);
    if (cells === null) inside = false;
    else if (header.every((name, index) => cells[index] === name)) inside = true;
    else if (inside && !cells.every((cell) => /^:?-+:?$/.test(cell))) found.push(cells);
  }
  return found;
}

/** The rows of the audit: every table with the six columns. A proof is a test id or `step <id>` of the manual script. */
function parseAudit(markdown: string): Row[] {
  return tablesWith(markdown, HEADER).map((cells) => {
    const [key = '', requirement = '', status = '', proof = '', fileCell = '', note = ''] = cells;
    if (cells.length !== HEADER.length) throw new Error(`audit row ${key}: expected ${String(HEADER.length)} cells`);
    const ids: string[] = [];
    const steps: string[] = [];
    for (const token of proof === '' ? [] : proof.split(',').map((part) => part.trim())) {
      const step = /^step (\S+)$/.exec(token)?.[1];
      if (step !== undefined) steps.push(step);
      else if (token.match(ID)?.[0] === token) ids.push(token);
      else throw new Error(`audit row ${key}: "${token}" is neither a whole test id nor "step <id>"`);
    }
    const files = [...fileCell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
    return { key, requirement, status, ids, steps, files, note };
  });
}

/** The leftmost name of a callee and what hangs on it: `it`, `each` of `it.each(table)`. */
function chainOf(expression: ts.Expression): string[] {
  if (ts.isIdentifier(expression)) return [expression.text];
  if (ts.isPropertyAccessExpression(expression)) return [...chainOf(expression.expression), expression.name.text];
  if (ts.isCallExpression(expression)) return chainOf(expression.expression);
  if (ts.isTaggedTemplateExpression(expression)) return chainOf(expression.tag);
  return [];
}

const DECLARATION = /^(?:it|test|describe(?:[A-Z]\w*)?)$/;
const BANNED = new Set(['skip', 'todo', 'only', 'fixme']);

/** Whether a suite declares a test: a body that is a name (a shared function) counts, an empty one does not. */
function runsSomething(body: ts.Node): boolean {
  if (ts.isIdentifier(body)) return true;
  if (ts.isCallExpression(body)) {
    const [root = ''] = chainOf(body.expression);
    if (root === 'it' || root === 'test') return true;
  }
  return ts.forEachChild(body, (child) => (runsSomething(child) ? true : undefined)) === true;
}

function scanSource(source: string, fileName: string): Scan {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const ids = new Set<string>();
  const banned: string[] = [];
  const report = (node: ts.Node, what: string): void => {
    banned.push(`${String(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)}: ${what}`);
  };
  const visit = (node: ts.Node, inTest: boolean): void => {
    let entersTest = false;
    if (ts.isCallExpression(node)) {
      const [root = '', ...members] = chainOf(node.expression);
      if (DECLARATION.test(root)) {
        const marker = members.find((member) => BANNED.has(member));
        // only the outer call of `it.skip.each(table)(title, body)` has the title
        if (marker !== undefined && !ts.isCallExpression(node.parent)) report(node, `${root}.${marker}`);
        const [title, body] = node.arguments;
        const isStep = root === 'test' && members.includes('step');
        const isSuite = root.startsWith('describe') || members.includes('describe');
        const isText =
          title !== undefined &&
          (ts.isStringLiteralLike(title) || ts.isTemplateExpression(title) || ts.isBinaryExpression(title));
        if (isText && (!inTest || isStep)) {
          if (body === undefined) report(node, `${root} without a body`);
          else if (marker === undefined && (!isSuite || runsSomething(body))) {
            for (const id of title.getText(file).match(ID) ?? []) ids.add(id);
          }
        }
        entersTest = (root === 'it' || root === 'test') && !isSuite;
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, inTest || entersTest);
    });
  };
  visit(file, false);
  return { ids, banned };
}

/** What a set of rows gets wrong. */
function problemsOf(rows: readonly Row[], expected: Expectations, facts: Facts): string[] {
  const problems: string[] = [];
  const count = new Map<string, number>();
  for (const row of rows) count.set(row.key, (count.get(row.key) ?? 0) + 1);
  for (const key of expected.keys) {
    if (!count.has(key)) problems.push(`the requirement ${key} has no row`);
  }
  for (const [key, times] of count) {
    if (times > 1) problems.push(`the requirement ${key} has ${String(times)} rows`);
  }
  const referenced = new Set<string>();
  for (const row of rows) {
    const fail = (what: string): void => {
      problems.push(`row ${row.key}: ${what}`);
    };
    if (!expected.keys.includes(row.key)) fail('the key is not in the list of requirements');
    if (row.requirement === '') fail('no requirement');
    const wanted = expected.gated.includes(row.key)
      ? 'gated-B'
      : expected.postponed.includes(row.key)
        ? 'postponed'
        : expected.dropped.includes(row.key)
          ? 'dropped'
          : 'proven';
    if (row.status !== wanted) fail(`the status is "${row.status}", expected "${wanted}"`);
    if (row.status === 'proven') {
      if (row.ids.length + row.steps.length === 0) fail('no proof');
    } else if (row.note === '') {
      fail('a row that is not proven says why and when in its note');
    }
    for (const step of row.steps) {
      if (!facts.steps.has(step)) fail(`the manual script has no step ${step}`);
    }
    for (const id of row.ids) {
      if (!facts.matrix.has(id)) fail(`${id} is not in the acceptance matrix of docs/testing.md`);
      if (!row.files.some((file) => facts.scan(file)?.ids.has(id) === true)) {
        fail(`${id} is in no title of a test of the files of the row`);
      }
    }
    for (const file of row.files) {
      const scan = facts.scan(file);
      referenced.add(file);
      if (scan === null) fail(`the file ${file} does not exist`);
      else if (!row.ids.some((id) => scan.ids.has(id))) fail(`the file ${file} holds none of the ids of the row`);
    }
  }
  for (const file of referenced) {
    for (const what of facts.scan(file)?.banned ?? []) problems.push(`${file}:${what}`);
  }
  return problems;
}

const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const audit = (): string => read(join(DOCS, 'requirements-audit.md'));

function repositoryFacts(): Facts {
  const scans = new Map<string, Scan | null>();
  const matrixRows = tablesWith(read(join(DOCS, 'testing.md')), ['Row', 'Requirement', 'Proving ids', 'Files']);
  const manual = tablesWith(read(join(DOCS, 'manual-acceptance.md')), ['Step']);
  return {
    matrix: new Set(matrixRows.flatMap((cells) => (cells[2] ?? '').match(ID) ?? [])),
    steps: new Set(manual.map((cells) => cells[0] ?? '')),
    scan: (file) => {
      const known = scans.get(file);
      if (known !== undefined) return known;
      const path = join(RUNTIME, file);
      const scan = /\.(?:test|spec)\.tsx?$/.test(file) && existsSync(path) ? scanSource(read(path), file) : null;
      scans.set(file, scan);
      return scan;
    },
  };
}

interface Spot {
  readonly id: string;
  readonly file: string;
  readonly find: string;
  readonly replace: string;
  readonly test: string;
  readonly expect: string;
}

describe('TC-AUDREQ-01 the requirements audit of the first release', () => {
  it('has one row per requirement, each with the status the list gives it and a proof that exists', () => {
    const rows = parseAudit(audit());
    const expected = { keys: KEYS, postponed: POSTPONED, dropped: DROPPED, gated: GATED_B };

    expect(new Set(KEYS).size, 'a key is listed twice').toBe(KEYS.length);
    expect(problemsOf(rows, expected, repositoryFacts())).toEqual([]);
  });

  it('points at nothing that a clean checkout does not have', () => {
    expect(audit()).not.toMatch(/\.dev\b/);
  });

  it('has five mutation spot checks, and each one still applies to the code and names a test that exists', () => {
    const table = JSON.parse(read(join(RUNTIME, 'scripts', 'mutation-spot-check.json'))) as { spots: Spot[] };
    const facts = repositoryFacts();

    expect(table.spots.map((spot) => spot.id)).toEqual([
      'origin-refusal',
      'needs-you-versus-ready',
      'wait-exit-codes',
      'first-snapshot-silent',
      'stop-guard',
    ]);
    for (const spot of table.spots) {
      const source = read(join(RUNTIME, '..', spot.file));
      expect(source.split(spot.find).length - 1, `${spot.id}: the text to patch`).toBe(1);
      expect(spot.replace, spot.id).not.toBe(spot.find);
      expect(facts.scan(spot.test)?.ids.has(spot.expect), `${spot.id}: ${spot.expect} in ${spot.test}`).toBe(true);
      expect(audit(), `${spot.id}: its result is recorded`).toContain(`| ${spot.id} `);
    }
  });

  it('reports a missing row, a missing proof, an open row and a gated row outside its list, each by name', () => {
    const facts: Facts = {
      matrix: new Set(['TC-UI-01', 'TC-UI-02']),
      steps: new Set(['M1']),
      scan: (file) => (file === 'a.test.ts' ? { ids: new Set(['TC-UI-01']), banned: [] } : null),
    };
    const table = [
      '| Key | Requirement | Status | Proof | Files | Note |',
      '| --- | --- | --- | --- | --- | --- |',
      '| one | a | proven | TC-UI-02, TC-UI-03, step M2 | `a.test.ts`, `gone.test.ts` | |',
      '| two | b | open | | | |',
      '| three | | gated-B | step M1 | | later |',
      '| four | d | proven | | | |',
      '| four | d | proven | step M1 | | |',
    ].join('\n');
    const expected = { keys: ['one', 'two', 'three', 'four', 'five'], postponed: [], dropped: [], gated: [] };

    expect(problemsOf(parseAudit(table), expected, facts)).toEqual([
      'the requirement five has no row',
      'the requirement four has 2 rows',
      'row one: the manual script has no step M2',
      'row one: TC-UI-02 is in no title of a test of the files of the row',
      'row one: TC-UI-03 is not in the acceptance matrix of docs/testing.md',
      'row one: TC-UI-03 is in no title of a test of the files of the row',
      'row one: the file a.test.ts holds none of the ids of the row',
      'row one: the file gone.test.ts does not exist',
      'row two: the status is "open", expected "proven"',
      'row two: a row that is not proven says why and when in its note',
      'row three: no requirement',
      'row three: the status is "gated-B", expected "proven"',
      'row four: no proof',
    ]);
  });

  it('refuses a proof that is not a whole test id or a manual step', () => {
    const table = `| ${HEADER.join(' | ')} |\n| - | - | - | - | - | - |\n| one | a | proven | TC-UI-01, 02 | | |`;

    expect(() => parseAudit(table)).toThrow('"02" is neither a whole test id nor "step <id>"');
  });

  it('counts no id of a skipped, postponed, focused or empty test, and reports each of them', () => {
    // joined, so that the scan of this file never sees these declarations
    const source = [
      "it.skip('TC-UI-01 a', () => {});",
      "it.todo('TC-UI-02 b');",
      "describe.only('TC-UI-03 c', () => { it('d', () => {}); });",
      "describe('TC-UI-04 nothing inside', () => {});",
      "test('TC-UI-05 e', () => { test.skip(true, 'no'); });",
      "it.skip.each([1])('TC-UI-06 %s', () => {});",
      "it.skipIf(false)('TC-UI-07 runs on this platform', () => {});",
      "describe('TC-UI-08 f', () => { it.each([1])('g %s', () => {}); });",
    ].join('\n');

    const scan = scanSource(source, 'probe.test.ts');

    expect([...scan.ids].sort()).toEqual(['TC-UI-05', 'TC-UI-07', 'TC-UI-08']);
    expect(scan.banned).toEqual([
      '1: it.skip',
      '2: it.todo',
      '2: it without a body',
      '3: describe.only',
      '5: test.skip',
      '6: it.skip',
    ]);
  });
});
