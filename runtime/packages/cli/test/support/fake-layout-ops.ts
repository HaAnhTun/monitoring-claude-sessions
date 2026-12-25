// A scripted `LayoutOps` for the unit tests of the `layout` and `customize` commands, and the command context they run in. No
// file and no process: every answer is what the test said, and every call is recorded.
import type { OpContext } from '@mcs/engine';
import { layoutHashOf, type ProposeInput, type ProposeResult } from '@mcs/engine/customize';
import { DEFAULT_LAYOUT, normalizeLayout, type LayoutDocument, type Proposal } from '@mcs/shared/layout';

import type { InstanceState, LayoutFile, LayoutOps, LayoutState, ReportRead } from '../../src/layout/ops-port.ts';
import type { CommandContext } from '../../src/main.ts';

export const STOPPED: InstanceState = {
  initialized: true,
  running: false,
  url: null,
  viewers: null,
  boundSlots: null,
};

export const RUNNING: InstanceState = {
  initialized: true,
  running: true,
  url: 'http://127.0.0.1:18321',
  viewers: 1,
  boundSlots: [],
};

export const builtinDocument = (): LayoutDocument => normalizeLayout(DEFAULT_LAYOUT);

/** The state of an app where nothing was ever applied. */
export function freshState(over: Partial<LayoutState> = {}): LayoutState {
  const document = builtinDocument();
  return {
    home: 'D:\\mcs-home\\instances\\user\\customize',
    applied: {
      id: 'default',
      hash: layoutHashOf(document),
      seq: 0,
      source: 'builtin',
      document,
      appliedAt: null,
      by: 'builtin',
    },
    load: { ok: true, code: null },
    enabled: false,
    layouts: [
      {
        id: 'default',
        builtin: true,
        file: false,
        active: true,
        state: 'ok',
        title: document.title,
        findings: [],
      },
    ],
    pending: [],
    driftOnDisk: false,
    ...over,
  };
}

export interface FakeScript {
  readonly state?: LayoutState | Error;
  readonly instance?: InstanceState | Error;
  readonly files?: Readonly<Record<string, LayoutFile>>;
  readonly proposed?: ProposeResult | Error;
  /** What the store holds, or one answer for each read; the last answer stays. */
  readonly stored?: readonly Proposal[];
  readonly reads?: readonly (Proposal | null)[];
  readonly reports?: ReportRead | readonly ReportRead[];
}

export interface FakeLayoutOps extends LayoutOps {
  readonly calls: string[];
  /** What was asked of `propose`. */
  readonly staged: ProposeInput[];
}

const answer = <T>(value: T | Error): Promise<T> =>
  value instanceof Error ? Promise.reject(value) : Promise.resolve(value);

/** The next answer of a script; the last one stays. */
function nextOf<T>(answers: T[]): T | undefined {
  return answers.length > 1 ? answers.shift() : answers[0];
}

export function fakeLayoutOps(script: FakeScript = {}): FakeLayoutOps {
  const calls: string[] = [];
  const staged: ProposeInput[] = [];
  const reads = [...(script.reads ?? [])];
  const reports: ReportRead[] = [script.reports ?? { running: false }].flat();
  return {
    calls,
    staged,
    state() {
      calls.push('state');
      return answer(script.state ?? freshState());
    },
    instance() {
      calls.push('instance');
      return answer(script.instance ?? STOPPED);
    },
    read(_ctx, id) {
      calls.push(`read ${id}`);
      return Promise.resolve(script.files?.[id] ?? { kind: 'absent' });
    },
    propose(_ctx, input) {
      calls.push('propose');
      staged.push(input);
      return answer(script.proposed ?? { proposal: null, existing: false, unchanged: true });
    },
    proposal(_ctx, id) {
      calls.push(`proposal ${id}`);
      if (script.reads !== undefined) return Promise.resolve(nextOf(reads) ?? null);
      return Promise.resolve(script.stored?.find((one) => one.id === id) ?? null);
    },
    proposals() {
      calls.push('proposals');
      return Promise.resolve(script.stored ?? []);
    },
    reports() {
      calls.push('reports');
      return Promise.resolve(nextOf(reports) ?? { running: false });
    },
  };
}

export interface ContextOptions {
  readonly positionals?: readonly string[];
  readonly flags?: readonly string[];
  readonly strings?: Readonly<Record<string, string>>;
  /** Options that were repeated. */
  readonly lists?: Readonly<Record<string, readonly string[]>>;
  readonly clock?: OpContext['clock'];
  readonly json?: boolean;
  readonly skillDir?: string;
}

export function contextOf(options: ContextOptions = {}): CommandContext {
  const { positionals = [], flags = [], strings = {}, lists = {}, json = false, skillDir = 'skill' } = options;
  const clock = options.clock ?? { now: () => 0 };
  return {
    op: { root: 'R', skillDir, runtimeDir: 'runtime', clock } as unknown as OpContext,
    args: {
      positionals,
      string: (name) => strings[name],
      strings: (name) => lists[name] ?? (strings[name] === undefined ? [] : [strings[name]]),
      flag: (name) => flags.includes(name),
      int: (name) => (strings[name] === undefined ? undefined : Number(strings[name])),
    },
    scope: 'user',
    deps: {},
    json,
    globalOptions: {},
    catalog: { all: () => Promise.resolve([]), find: () => Promise.resolve(null) },
  };
}
