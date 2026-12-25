// The pure parts of the load benchmark of the layout surface (CAW-130, `bench/layout-load.mjs`): the relative budget, its
// verdicts, and the document and proposals it loads an instance with. The run itself starts an instance and is not a test.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  BUILTIN_PANELS,
  MAX_PANELS,
  MAX_TAB_ITEMS,
  NOTES_MAX_BYTES,
  PROPOSALS_PENDING_MAX,
  catalogueFromDefinitions,
  parseLayoutText,
  validateLayout,
  type LayoutDocument,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

interface Row {
  id: string;
  status: 'PASS' | 'FAIL' | 'NOT MEASURED';
  checks: { figure: number | null; limit: number }[];
}
interface LoadModule {
  PHASES: readonly string[];
  BUDGET_RATIO: number;
  PROPOSALS: number;
  worstCaseLayout: (id?: string) => unknown;
  proposalDocuments: (base: unknown, count?: number) => unknown[];
  evaluateLoad: (samples: Partial<Record<'off' | 'idle' | 'worst', number[][]>>) => Row[];
}

const FILE = resolve(import.meta.dirname, '..', '..', 'bench', 'layout-load.mjs');
const load = async (): Promise<LoadModule> => (await import(pathToFileURL(FILE).href)) as LoadModule;

const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);

/** The document as the app would read it from a file, with no error against the panel types of the app. */
function accepted(value: unknown): LayoutDocument {
  const parsed = parseLayoutText(JSON.stringify(value));
  expect(parsed.ok ? [] : parsed.findings).toEqual([]);
  if (!parsed.ok) throw new Error('not a layout');
  expect(validateLayout(parsed.doc, catalogue).filter((finding) => finding.severity === 'error')).toEqual([]);
  return parsed.doc;
}

/** 100 echo times whose p99 is `p99`. */
const round = (p99: number): number[] => [...Array<number>(98).fill(1), p99, p99 + 50];

describe('AUD-40: the budget of the layout load benchmark', () => {
  it('is 10 percent above the baseline of the same run', async () => {
    const { BUDGET_RATIO, PHASES, evaluateLoad } = await load();
    expect(BUDGET_RATIO).toBe(1.1);
    expect(PHASES).toEqual(['off', 'idle', 'worst']);
    const rows = evaluateLoad({ off: [round(100)], idle: [round(110)], worst: [round(111)] });
    expect(rows.map((row) => [row.id, row.status, row.checks[0]?.figure, row.checks[0]?.limit])).toEqual([
      ['L1', 'PASS', 110, 110],
      ['L2', 'FAIL', 111, 110],
    ]);
  });

  it('takes the middle round, so one slow round decides nothing', async () => {
    const { evaluateLoad } = await load();
    const rows = evaluateLoad({
      off: [round(100), round(500), round(100)],
      idle: [round(105), round(105), round(900)],
      worst: [round(100), round(100), round(100)],
    });
    expect(rows.map((row) => row.status)).toEqual(['PASS', 'PASS']);
  });

  it('passes nothing that was not measured', async () => {
    const { evaluateLoad } = await load();
    expect(evaluateLoad({}).map((row) => row.status)).toEqual(['NOT MEASURED', 'NOT MEASURED']);
    expect(evaluateLoad({ off: [round(100)], idle: [round(100)], worst: [] }).map((row) => row.status)).toEqual([
      'PASS',
      'NOT MEASURED',
    ]);
    expect(evaluateLoad({ idle: [round(1)], worst: [round(1)] }).map((row) => row.status)).toEqual([
      'NOT MEASURED',
      'NOT MEASURED',
    ]);
  });
});

describe('AUD-41: what the benchmark loads an instance with', () => {
  it('builds a valid document at the limits of the format', async () => {
    const { worstCaseLayout } = await load();
    const doc = accepted(worstCaseLayout());
    const panels = Object.values(doc.panels);
    expect(panels).toHaveLength(MAX_PANELS);
    expect(JSON.stringify(doc)).toContain(
      `"items":[${Array.from({ length: MAX_TAB_ITEMS }, (_, i) => `"panel-0-${String(i)}"`).join(',')}]`,
    );
    const note = String((doc as Record<string, unknown>)['x-note']);
    expect(note.length).toBeGreaterThan(NOTES_MAX_BYTES * 0.9);
  });

  it('builds as many different proposals as the store lets wait', async () => {
    const { PROPOSALS, proposalDocuments, worstCaseLayout } = await load();
    expect(PROPOSALS).toBe(PROPOSALS_PENDING_MAX);
    const base = accepted(worstCaseLayout());
    const texts = proposalDocuments(base).map((doc) => JSON.stringify(accepted(doc)));
    expect(new Set([JSON.stringify(base), ...texts]).size).toBe(PROPOSALS + 1);
  });
});
