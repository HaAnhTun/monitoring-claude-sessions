// @vitest-environment node
// The spike gate (ADR 0125): the splitter library is used only on verdicts of the owner. An item the renderer stands on that
// has no verdict (empty or `pending`, which means unverified) fails this test, and so does a failed item without a fallback.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const RESULTS = resolve(import.meta.dirname, '../../../../../docs/design/layout-spike-results.md');

/** The rows the renderer stands on, by the start of their first cell (backticks left out). */
const REQUIRED = ['1.', '4.', '6.', '7.', 'Mixed px and percent child'];

interface Row {
  readonly item: string;
  readonly verdict: string;
  readonly fallback: string;
}

/** The rows of the table under `## Rows`: item, criterion, evidence, verdict, fallback. */
function rowsOf(markdown: string): Row[] {
  const section = /^## Rows$([\s\S]*?)(?=^##)/m.exec(`${markdown}\n##`)?.[1] ?? '';
  return section
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) => {
      const cells = line
        .slice(1, line.lastIndexOf('|'))
        .split('|')
        .map((cell) => cell.trim());
      return {
        item: (cells[0] ?? '').replaceAll('`', ''),
        verdict: (cells[3] ?? '').toLowerCase(),
        fallback: cells[4] ?? '',
      };
    });
}

function gateProblems(markdown: string): string[] {
  const rows = rowsOf(markdown);
  const problems: string[] = [];
  for (const start of REQUIRED) {
    const row = rows.find((candidate) => candidate.item.startsWith(start));
    if (row === undefined) problems.push(`no row: ${start}`);
    else if (row.verdict !== 'pass' && row.verdict !== 'fail') problems.push(`no verdict: ${row.item}`);
  }
  for (const row of rows) {
    if (row.verdict === 'fail' && /^(?:|-|none)$/i.test(row.fallback)) problems.push(`no fallback: ${row.item}`);
  }
  return problems;
}

const table = (verdict: string, fallback: string, items: readonly string[] = REQUIRED): string =>
  [
    '## Rows',
    '',
    '| Item | Criterion | Evidence | Owner verdict | Fallback if it fails |',
    '|---|---|---|---|---|',
    ...items.map((item) => `| ${item} row | c | e | ${verdict} | ${fallback} |`),
    '',
    '## After',
  ].join('\n');

describe('the spike gate of the layout renderer', () => {
  it('has a verdict on every row the renderer stands on, and a fallback for every failed one', () => {
    expect(gateProblems(readFileSync(RESULTS, 'utf8').replaceAll('\r\n', '\n'))).toEqual([]);
  });

  it('accepts pass, and fail with a named fallback', () => {
    expect(gateProblems(table('pass', 'x'))).toEqual([]);
    expect(gateProblems(table('fail', 'own renderer'))).toEqual([]);
  });

  it.each(['', 'pending', 'PENDING'])('fails on the verdict "%s"', (verdict) => {
    expect(gateProblems(table(verdict, 'x'))).toHaveLength(REQUIRED.length);
  });

  it.each(['', '-', 'none'])('fails on a failed row whose fallback is "%s"', (fallback) => {
    expect(gateProblems(table('fail', fallback))).toHaveLength(REQUIRED.length);
  });

  it('fails when a row is missing', () => {
    expect(gateProblems(table('pass', 'x', REQUIRED.slice(1)))).toEqual(['no row: 1.']);
    expect(gateProblems('nothing')).toHaveLength(REQUIRED.length);
  });
});
