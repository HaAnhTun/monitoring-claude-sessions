// A tripwire for agent control (CAW-104, design amendment A.13): every invariant of the group is proved by a behavioural row of
// the adversarial matrix, and this test fails only when such a row is missing. It reads the titles of the integration and
// real-terminal tests; a row that stands in a comment, or is skipped, is no row. It proves nothing by itself: the rows do.
// The invariants and what they hold against: docs/decisions/0116-agent-control-under-human-grants.md.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '..', '..', 'packages');

/** Each invariant with the rows of the matrix that prove it. */
const INVARIANTS: Readonly<Record<string, { readonly what: string; readonly rows: readonly number[] }>> = {
  I1: { what: 'off at every start; only a person turns it on', rows: [73] },
  I2: { what: 'no grant created, widened or extended without a person', rows: [74] },
  I3: { what: 'a bearer on the routes of an agent only; no browser', rows: [70, 71, 72] },
  I4: { what: 'typed operations only', rows: [89] },
  I5: { what: 'a grant reaches only what it names', rows: [79, 96] },
  I6: { what: 'no privilege escalation at a spawn or a prompt', rows: [81, 97] },
  I7: { what: 'typed only into a session observed as ready', rows: [75, 76] },
  I8: { what: 'what comes back is bounded, labelled and text', rows: [82] },
  I9: { what: 'audited as metadata, fail closed, one click pauses', rows: [85, 87] },
  I10: { what: 'memory only; the audit alone stays', rows: [92] },
  I11: { what: 'a child inherits no control', rows: [83] },
  I12: { what: 'a person can take any session back', rows: [84] },
  'A.2': { what: 'the residual is pinned: nothing stops an agent inside a terminal', rows: [88] },
  'A.4': { what: 'every sign-in link is audited', rows: [86] },
};

/** A title of `describe`, `it` or `it.each(...)`: a string that opens an argument list and is followed by the callback. */
const TITLE = /\(\s*(?:'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\\n])*)`)\s*,/g;

/** The numbers of the `TC-SEC` rows that the titles of one test source name, comments and skipped tests left out. */
function rowsOf(source: string): number[] {
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  const rows: number[] = [];
  for (const match of code.matchAll(TITLE)) {
    const call = code.slice(Math.max(0, match.index - 40), match.index);
    if (/\.(?:skip|todo|skipIf|runIf)\b[^\n]*$/.test(call)) continue;
    const title = match[1] ?? match[2] ?? match[3] ?? '';
    for (const id of title.matchAll(/TC-SEC-(\d+)/g)) rows.push(Number(id[1]));
  }
  return rows;
}

/** The integration and real-terminal tests of every package: where behaviour is proved. */
function behaviouralTests(): string[] {
  return readdirSync(PACKAGES).flatMap((name) => {
    const folder = join(PACKAGES, name, 'test');
    let entries;
    try {
      entries = readdirSync(folder, { recursive: true, withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isFile() && /\.(?:int|pty)\.test\.ts$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name));
  });
}

describe('agent control: every invariant has its behavioural row', () => {
  it('finds the row of each invariant in a title of an integration or real-terminal test', () => {
    const found = new Set(behaviouralTests().flatMap((file) => rowsOf(readFileSync(file, 'utf8'))));
    const missing = Object.entries(INVARIANTS).flatMap(([id, { what, rows }]) =>
      rows.filter((row) => !found.has(row)).map((row) => `${id} (${what}): no test titled TC-SEC-${String(row)}`),
    );
    expect(missing).toEqual([]);
  });

  it('counts a title, and neither a comment, a skipped test nor a mention in a message', () => {
    const source = [
      "// describe('TC-SEC-90 in a comment', () => {});",
      "describe.skip('TC-SEC-91 skipped', () => {});",
      "describe('TC-SEC-92 counted', () => {",
      "  it.each([['a']])('TC-SEC-93 counted with %s', () => {});",
      '  it(',
      "    'TC-SEC-94 counted on its own line (TC-SEC-95)',",
      '    () => {},',
      '  );',
      "  expect(reply.status, 'TC-SEC-96 is a message');",
      '});',
    ].join('\n');
    expect(rowsOf(source)).toEqual([92, 93, 94, 95]);
  });
});
