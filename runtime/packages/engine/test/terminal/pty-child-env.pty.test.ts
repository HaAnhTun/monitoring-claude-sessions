// The environment of a session, seen from inside a real one (CAW-80, ADR 0115; ids TC-SPN-01 to 03). The production terminal service
// over the real pseudo console starts this Node with a small script that prints the variables it sees. The service environment pretends
// to be a server that was started inside another terminal: Windows Terminal, tmux, and a session of this app. Windows only; a missing
// addon FAILS the run.
import { TerminalOutput, describePtyTests, scaled, waitFor } from '@mcs/testkit';
import { expect, it } from 'vitest';

import { PER_TEST_TIMEOUT_MS, outputWaitMs, useRealHarnesses, type RealHarness } from './real-harness.ts';

const NAMES = [
  'WT_SESSION',
  'WT_PROFILE_ID',
  'TMUX',
  'TMUX_PANE',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'CAW_ENV',
  'CAW_TERMINAL',
] as const;

/** What the server inherited from the terminal it was started in. */
const PARENT: Readonly<Record<string, string>> = {
  WT_SESSION: 'parent-window',
  WT_PROFILE_ID: 'parent-profile',
  TMUX: 'parent-socket',
  TMUX_PANE: 'parent-pane',
  TERM_PROGRAM: 'parent-program',
  TERM_PROGRAM_VERSION: '9.9.9',
  CAW_ENV: '0',
  CAW_TERMINAL: 'other',
};

/**
 * One line per variable, `SEEN <name>=[<value>]`, and `SEEN END`; then it waits for the kill of the harness. The marker of the run is
 * part of the command line, so the harness can prove that no such process is left.
 */
const probeScript = (marker: string): string =>
  `/* ${marker} */ for (const n of ${JSON.stringify(NAMES)}) console.log('SEEN ' + n + '=[' + (process.env[n] ?? '-') + ']');` +
  ` console.log('SEEN END'); setInterval(() => {}, 1000);`;

/** Creates one session that runs the probe and returns its name and the variables that it saw. */
async function probe(h: RealHarness): Promise<{ name: string; seen: Record<string, string> }> {
  h.config.args = ['-e', probeScript(h.marker)];
  const info = await h.service.create({ folder: h.projectDir(), cols: 200, rows: 40 });
  h.track(info.pid);
  const output = new TerminalOutput();
  h.service.get(info.name)?.attach({
    send: (chunk) => {
      output.push(chunk);
    },
    end: () => undefined,
  });
  await waitFor(() => output.text().includes('SEEN END'), {
    timeoutMs: outputWaitMs(),
    intervalMs: scaled(50),
    what: 'the variables of the child',
  });
  const seen = Object.fromEntries(
    [...output.text().matchAll(/SEEN ([A-Z_]+)=\[([^\]]*)\]/g)].map((match) => [match[1] ?? '', match[2] ?? '']),
  );
  return { name: info.name, seen };
}

describePtyTests('the environment of a session, from inside', () => {
  const start = useRealHarnesses();
  const harness = (keep: string[] = []): RealHarness =>
    start({ route: 'shim', config: { command: process.execPath, envKeep: keep }, env: PARENT });

  it(
    'TC-SPN-01 the identity of the terminal of the server does not reach the child, unless terminal.envKeep names it',
    async () => {
      const h = harness();
      const { seen } = await probe(h);
      expect(seen).toMatchObject({ WT_SESSION: '-', WT_PROFILE_ID: '-', TMUX: '-', TMUX_PANE: '-' });
      await h.close();

      const kept = harness(['WT_SESSION']);
      const second = await probe(kept);
      expect(second.seen).toMatchObject({ WT_SESSION: 'parent-window', TMUX: '-' });
      await kept.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'TC-SPN-02 the child sees CAW_ENV=1 and the name of its own session, never the inherited one',
    async () => {
      const h = harness();
      const first = await probe(h);
      const second = await probe(h);
      expect(first.name).not.toBe(second.name);
      expect(first.seen).toMatchObject({ CAW_ENV: '1', CAW_TERMINAL: first.name });
      expect(second.seen).toMatchObject({ CAW_ENV: '1', CAW_TERMINAL: second.name });
      await h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'TC-SPN-03 the child sees TERM_PROGRAM=CAW and no version of the program of the server',
    async () => {
      const h = harness();
      const { seen } = await probe(h);
      expect(seen).toMatchObject({ TERM_PROGRAM: 'CAW', TERM_PROGRAM_VERSION: '-' });
      await h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );
});
