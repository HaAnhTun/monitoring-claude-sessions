// The hook handler never fails its provider (05 4.9 `hook-failsafe`, SEC-25, 02 2.2): whatever is broken around it, it exits
// 0, says nothing and returns within a second. The three ways it is run are the in-skill stub, the built handler
// (`direct: true`) and the stable copy under `MCS_HOME/hooks` that a settings file names (ADR 0070), built from the current
// sources.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installHookScript } from '@mcs/engine';
import { allocatePort, hookPayload, runHookHandler, type RunHookOptions } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as bundleModule from '../../scripts/bundle.mjs';
import { createRig, publishRoute, spoolLines, transcriptPath, type Rig } from './_rig.ts';

const { ENTRIES, buildBundle } = bundleModule as unknown as {
  ENTRIES: Record<string, string>;
  buildBundle: (opts: { outDir: string; entries?: Record<string, string>; web?: boolean }) => Promise<unknown>;
};

const SESSION = 'a0000000-0000-4000-8000-00000000000c';
const STUB = fileURLToPath(new URL('../../../skills/monitoring-claude-sessions/scripts/mcs-hook.mjs', import.meta.url));
/** SEC-25: the provider waits for the hook, so a broken monitor may cost it less than this. */
const BUDGET_MS = 1000;

let buildRoot = '';

beforeAll(async () => {
  buildRoot = mkdtempSync(path.join(tmpdir(), 'mcs-failsafe-bundle-'));
  await buildBundle({ outDir: buildRoot, entries: { 'mcs-hook': ENTRIES['mcs-hook'] ?? '' }, web: false });
}, 120_000);

afterAll(() => {
  if (buildRoot !== '') rmSync(buildRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Entry = Pick<RunHookOptions, 'direct' | 'bundle'>;

const ENTRY_POINTS: readonly (readonly [string, (rig: Rig) => Promise<Entry>])[] = [
  ['the in-skill stub', () => Promise.resolve({})],
  ['the built handler', () => Promise.resolve({ direct: true })],
  [
    'the stable copy under MCS_HOME/hooks',
    async (rig) => {
      await installHookScript({ source: path.join(buildRoot, 'mcs-hook.mjs'), mcsHome: rig.mcsHome });
      return { bundle: path.join(rig.mcsHome, 'hooks') };
    },
  ],
];

const payloadOf = (rig: Rig): Record<string, unknown> =>
  hookPayload('Stop', {
    sessionId: SESSION,
    cwd: path.join(rig.root, 'FIXTURE-cwd'),
    transcriptPath: transcriptPath(rig, SESSION),
  });

async function fireSilently(
  rig: Rig,
  entry: Entry,
  over: Pick<RunHookOptions, 'env' | 'rawStdin'> = {},
): Promise<number> {
  const run = await runHookHandler(payloadOf(rig), { mcsHome: rig.mcsHome, event: 'Stop', ...entry, ...over });
  expect({ code: run.code, stdout: run.stdout, stderr: run.stderr }).toEqual({ code: 0, stdout: '', stderr: '' });
  return run.durationMs;
}

/** The fastest of three runs: a start of Node on a busy machine must not decide what the handler costs. */
async function fastestOfThree(rig: Rig, entry: Entry): Promise<number> {
  const times: number[] = [];
  for (let n = 0; n < 3; n += 1) times.push(await fireSilently(rig, entry));
  return Math.min(...times);
}

/** The codes of `$MCS_HOME/logs/hook-handler.jsonl`, in order. */
function handlerCodes(mcsHome: string): string[] {
  const file = path.join(mcsHome, 'logs', 'hook-handler.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => (JSON.parse(line) as { code: string }).code);
}

/** What a server that runs, or ran, leaves in the workspace for the nudge. */
function writeState(rig: Rig, port: number): void {
  writeFileSync(path.join(rig.dir, 'state.json'), JSON.stringify({ instanceId: rig.instanceId, engine: 'node', port }));
}

async function listenSilently(port: number): Promise<Server> {
  // accepts and never answers: a server that hangs
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.unref();
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return server;
}

describe.each(ENTRY_POINTS)('the hook handler through %s', (_name, entryOf) => {
  it('server down or hung: exit 0 within a second, nothing printed, the event is kept in the spool', async () => {
    const rig = await createRig('res-hook-down');
    const entry = await entryOf(rig);
    await publishRoute(rig);
    expect(await fastestOfThree(rig, entry), 'no state file').toBeLessThan(BUDGET_MS);

    const port = await allocatePort();
    writeState(rig, port);
    expect(await fastestOfThree(rig, entry), 'a state file of a dead server').toBeLessThan(BUDGET_MS);

    const hung = await listenSilently(port);
    try {
      expect(await fastestOfThree(rig, entry), 'a hung server').toBeLessThan(BUDGET_MS);
    } finally {
      hung.close();
    }
    expect(spoolLines(rig)).toHaveLength(9);
  }, 60_000);

  it('a missing spool directory is created; a deleted workspace is skipped and never made again', async () => {
    const rig = await createRig('res-hook-spool');
    const entry = await entryOf(rig);
    await publishRoute(rig);
    rmSync(rig.spoolDir, { recursive: true, force: true });
    await fireSilently(rig, entry);
    expect(spoolLines(rig)).toHaveLength(1);

    rmSync(rig.dir, { recursive: true, force: true });
    await fireSilently(rig, entry);
    expect(existsSync(rig.dir)).toBe(false);
    expect(handlerCodes(rig.mcsHome)).toEqual(['SPOOL_WRITE_FAILED']);
  }, 60_000);

  it('MCS_HOOK_DISABLE=1 writes nothing at all', async () => {
    const rig = await createRig('res-hook-off');
    const entry = await entryOf(rig);
    await publishRoute(rig);
    await fireSilently(rig, entry, { env: { MCS_HOOK_DISABLE: '1' } });
    expect(spoolLines(rig)).toEqual([]);
    expect(handlerCodes(rig.mcsHome)).toEqual([]);
  }, 60_000);

  it('malformed stdin: exit 0, no spool line, a parse error in the handler log', async () => {
    const rig = await createRig('res-hook-junk');
    const entry = await entryOf(rig);
    await publishRoute(rig);
    const junk = ['{not json', '', '[1, 2]', '"text"', 'null', String.fromCharCode(0, 1, 2)];
    for (const rawStdin of junk) await fireSilently(rig, entry, { rawStdin });
    expect(spoolLines(rig)).toEqual([]);
    expect(handlerCodes(rig.mcsHome)).toEqual(junk.map(() => 'STDIN_PARSE_ERROR'));
  }, 60_000);
});

describe('a stub that cannot import its runtime', () => {
  /** A skill folder that holds the stub only, or the stub and a handler that does not load. */
  function skillWithStub(rig: Rig, handler: string | null): string {
    const skill = path.join(rig.root, 'broken-skill', 'skills', 'broken');
    mkdirSync(path.join(skill, 'scripts'), { recursive: true });
    const stub = path.join(skill, 'scripts', 'mcs-hook.mjs');
    copyFileSync(STUB, stub);
    if (handler !== null) {
      mkdirSync(path.join(skill, 'bundle'), { recursive: true });
      writeFileSync(path.join(skill, 'bundle', 'mcs-hook.mjs'), handler);
    }
    return stub;
  }

  it.each([
    ['no handler at all (the runtime is not built)', null],
    ['a handler that is cut in the middle', 'export async function runHook(argv) {'],
    ['a handler of another shape', 'export const nothing = 1;\n'],
  ])(
    '%s: exit 0, nothing printed, HANDLER_UNAVAILABLE logged',
    async (_name, handler) => {
      const rig = await createRig('res-hook-unbuilt');
      const stub = skillWithStub(rig, handler);
      // the hermetic environment of the rig, without the switch that would end the stub before it looks for a handler
      const env: Record<string, string> = { ...rig.env, MCS_HOME: rig.mcsHome };
      delete env['CAW_HOOK_DISABLE'];
      delete env['MCS_HOOK_DISABLE'];
      const run = spawnSync(process.execPath, ['--no-warnings', stub, '--mcs-hook', 'Stop'], {
        cwd: rig.root,
        env,
        input: JSON.stringify(payloadOf(rig)),
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
      expect({ code: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({ code: 0, stdout: '', stderr: '' });
      expect(handlerCodes(rig.mcsHome)).toEqual(['HANDLER_UNAVAILABLE']);
    },
    60_000,
  );
});
