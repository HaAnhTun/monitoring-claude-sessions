// The pure parts of the load benchmark of the layout surface (CAW-130, `bench/layout-load.mjs`): the relative budget, its
// verdicts, and the document and proposals it loads an instance with. The run itself starts an instance and is not a test.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { queryString, routes, toQuery } from '@mcs/shared';
import {
  BUILTIN_PANELS,
  DATA_LIMITS,
  DATA_SOURCES,
  DataPanelConfigSchema,
  dataQuerySchema,
  MAX_PANELS,
  MAX_TAB_ITEMS,
  NOTES_MAX_BYTES,
  PROPOSALS_PENDING_MAX,
  catalogueFromDefinitions,
  parseLayoutText,
  validateLayout,
  type LayoutDocument,
} from '@mcs/shared/layout';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
  evaluateLoad: (samples: Partial<Record<'off' | 'idle' | 'worst' | 'data', number[][]>>) => Row[];
  DATA_PANELS: readonly { readonly id: string; readonly path: string; readonly config: unknown }[];
  DATA_REFRESH_MS: number;
  DATA_SLOTS: number;
  WARMUP_MS: number;
  dataLayout: (id?: string) => unknown;
  dataUrls: () => string[];
  runLimited: (tasks: readonly (() => Promise<void>)[], slots: number) => Promise<void>;
  measure: (
    ctx: unknown,
    sessions: unknown,
    keys: number,
    done: string,
    pollMs: number,
    options?: { data?: boolean },
  ) => Promise<number[]>;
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
    expect(PHASES).toEqual(['off', 'idle', 'worst', 'data']);
    const rows = evaluateLoad({ off: [round(100)], idle: [round(110)], worst: [round(111)], data: [round(109)] });
    expect(rows.map((row) => [row.id, row.status, row.checks[0]?.figure, row.checks[0]?.limit])).toEqual([
      ['L1', 'PASS', 110, 110],
      ['L2', 'FAIL', 111, 110],
      ['L3', 'PASS', 109, 110],
    ]);
  });

  it('takes the middle round, so one slow round decides nothing', async () => {
    const { evaluateLoad } = await load();
    const rows = evaluateLoad({
      off: [round(100), round(500), round(100)],
      idle: [round(105), round(105), round(900)],
      worst: [round(100), round(100), round(100)],
      data: [round(100), round(111), round(112)],
    });
    expect(rows.map((row) => row.status)).toEqual(['PASS', 'PASS', 'FAIL']);
  });

  it('passes nothing that was not measured', async () => {
    const { evaluateLoad } = await load();
    const statuses = (samples: Parameters<LoadModule['evaluateLoad']>[0]) =>
      evaluateLoad(samples).map((row) => row.status);
    expect(statuses({})).toEqual(['NOT MEASURED', 'NOT MEASURED', 'NOT MEASURED']);
    expect(statuses({ off: [round(100)], idle: [round(100)], worst: [] })).toEqual([
      'PASS',
      'NOT MEASURED',
      'NOT MEASURED',
    ]);
    expect(statuses({ idle: [round(1)], worst: [round(1)], data: [round(1)] })).toEqual([
      'NOT MEASURED',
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

describe('AUD-42: the data panels of the load benchmark', () => {
  it('are eight valid panels with eight different requests at the shortest refresh', async () => {
    const { DATA_PANELS, DATA_REFRESH_MS, DATA_SLOTS, dataLayout, dataUrls } = await load();
    expect(DATA_PANELS).toHaveLength(8);
    expect(DATA_REFRESH_MS).toBe(DATA_LIMITS.refreshMinSeconds * 1000);
    expect(DATA_SLOTS).toBe(DATA_LIMITS.sourceConcurrency);
    const doc = accepted(dataLayout());
    const panels = Object.values(doc.panels).filter((panel) => panel.use === 'caw.data');
    expect(panels).toHaveLength(8);

    // each request is the one the page sends for its config
    const sent = DATA_PANELS.map(({ path, config }) => {
      const { source, query, refreshSeconds } = DataPanelConfigSchema.parse(config);
      expect(refreshSeconds, path).toBe(DATA_LIMITS.refreshMinSeconds);
      expect(routes[DATA_SOURCES[source].routeId].path).toBe(path);
      const text = queryString(toQuery(dataQuerySchema(source).parse(query)));
      return text === '' ? path : `${path}?${text}`;
    });
    expect(dataUrls()).toEqual(sent);
    expect(new Set(sent).size).toBe(8);
  });

  it('are asked as the page asks: never more than two at once, every one of them', async () => {
    const { runLimited } = await load();
    let inFlight = 0;
    let peak = 0;
    let done = 0;
    const task = async (): Promise<void> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      done += 1;
    };
    await runLimited(
      Array.from({ length: 8 }, () => task),
      2,
    );
    expect([done, peak]).toEqual([8, 2]);
  });
});

describe('AUD-43: a phase of the load benchmark that fails', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stops both of its polls when the flood session is gone', async () => {
    const { measure } = await load();
    vi.useFakeTimers();
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    let requests = 0;
    const ctx = {
      api: {
        get: () => {
          requests += 1;
          return Promise.resolve({ status: 200, headers: {} });
        },
      },
    };
    const flood = { client: { until: () => Promise.reject(new Error('the socket closed')), send: () => undefined } };

    const failed = expect(
      measure(ctx, { flood, echo: { client: {} } }, 0, 'done', 2000, { data: true }),
    ).rejects.toThrow('the socket closed');
    await vi.runOnlyPendingTimersAsync();
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;

    const atTheEnd = requests;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toBe(atTheEnd);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('AUD-44: the data requests of the load benchmark', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('start with the timed window, none of them in the warm-up', async () => {
    const { WARMUP_MS, dataUrls, measure } = await load();
    vi.useFakeTimers();
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const asked: string[] = [];
    const ctx = {
      api: {
        get: (url: string) => {
          if (url !== '/api/v3/layout') asked.push(url);
          return Promise.resolve({ status: 200, headers: {} });
        },
      },
    };
    let keys = 0;
    // one burst that stays open until the test ends it
    let endBurst = (): void => undefined;
    const flood = {
      client: {
        until: () =>
          new Promise<void>((done) => {
            endBurst = done;
          }),
        send: () => undefined,
      },
    };
    const echo = {
      client: {
        until: () => Promise.resolve({ at: 0 }),
        send: () => {
          keys += 1;
        },
      },
    };

    const measured = measure(ctx, { flood, echo }, 1, 'done', 2000, { data: true });
    await vi.advanceTimersByTimeAsync(WARMUP_MS - 1);
    expect([keys, asked]).toEqual([0, []]);
    await vi.advanceTimersByTimeAsync(1);
    expect(keys).toBe(1);
    expect(asked).toEqual(dataUrls());
    await vi.advanceTimersByTimeAsync(1000);
    endBurst();
    await measured;
  });
});
