// The rows whose end is stated by a chain log (06 6.3: S06b, S07): the session of S05, a START and an END line in the
// monitored repo, and `attempts` patterns in JavaScript syntax that read them (ADR 0059). The label of the run is the label
// of the session, and the START is a moment before its first record.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { begin } from './importer.ts';
import type { BuiltScenario, ScenarioId, ScenarioPlan, ScenarioResult, SessionPlan } from './types.ts';

const CHAIN_LOG = 'logs/chain.log';
/** The time of a chain line carries its offset, so the run is matched in every time zone. */
const ATTEMPTS = {
  label_prefix: 'scenario ',
  time_format: '%Y-%m-%d %H:%M:%S %z',
  start: String.raw`^(?<time>\S+ \S+ \S+) STEP (?<part>S[0-9]+b?) START attempt (?<n>[0-9]+) model (?<model>[a-z]+) effort (?<effort>[a-z]+)`,
  end: String.raw`^(?<time>\S+ \S+ \S+) STEP (?<part>S[0-9]+b?) END exit=(?<exit>[0-9]+) status=(?<status>[A-Z]+)`,
};

/** `YYYY-MM-DD HH:MM:SS +0000`. */
const chainTime = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} +0000`;

function firstRecordAt(lines: readonly string[]): number {
  const record: unknown = JSON.parse(lines[0] ?? '{}');
  if (typeof record === 'object' && record !== null && 'timestamp' in record && typeof record.timestamp === 'string')
    return Date.parse(record.timestamp);
  throw new Error('scenario: the first record of the run has no time');
}

function chainLog(id: ScenarioId, exit: number, status: string): (built: BuiltScenario) => ScenarioResult {
  return ({ result, builder }) => {
    const first = firstRecordAt(builder('main').lines());
    mkdirSync(join(result.repo, 'logs'), { recursive: true });
    const lines = [
      `${chainTime(first - 2000)} STEP ${id} START attempt 1 model sonnet effort medium`,
      `${chainTime(first + 5000)} STEP ${id} END exit=${String(exit)} status=${status}`,
    ];
    writeFileSync(join(result.repo, ...CHAIN_LOG.split('/')), `${lines.join('\n')}\n`);
    return {
      ...result,
      configJson: {
        ...result.configJson,
        panels: { machine: false, git: false, logs: false, ledger: false, chain_log: true, attempts: true },
        chain_log: CHAIN_LOG,
        attempts: ATTEMPTS,
      },
    };
  };
}

const session = (
  id: ScenarioId,
  lifecycle: SessionPlan['lifecycle'],
  rest: Partial<SessionPlan> = {},
): SessionPlan => ({
  key: 'main',
  ageS: 600,
  lifecycle, // S-1: attempts evidence
  script: (b) => {
    begin(b, id, 'one short task run by a chain');
    b.turnEnd();
  },
  ...rest,
});

export const ATTEMPTS_PLANS: readonly ScenarioPlan[] = [
  {
    id: 'S06b',
    title: 'completed (attempts)',
    sessions: [session('S06b', 'completed')],
    finish: chainLog('S06b', 0, 'PASS'),
  },
  {
    id: 'S07',
    title: 'failed (attempts and hooks)',
    sessions: [session('S07', 'failed', { hooks: [{ event: 'StopFailure', extra: { error: 'server_error' } }] })],
    finish: chainLog('S07', 1, 'FAIL'),
  },
];
