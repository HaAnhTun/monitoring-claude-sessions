// Canaries of agent control (CAW-104, design 11.3 rows 83, 85 and 91): the real control plane over real `Session` objects on a
// scripted pseudo terminal, with a real log file and a real audit file in a temp folder. A prompt, a note, an answer and a wrong
// bearer carry canary strings, and the real bearer of the grant is one more. After every operation, the refused ones too, nothing
// of them stands in a file, a log line, a thrown error or what the person's view and the audit answer; the bearer reaches no
// child environment. No program runs; every directory is a temp directory; the clock of the plane is real.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { systemClock, type ControlCreateGrantBody } from '@mcs/shared';
import { CANARY, useTempDirs, scanFilesFor, scanForCanaries } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { createLogger } from '../src/log/logger.ts';
import { AUDIT_KEPT_FILES, brokenChainLines, createControlAudit } from '../src/terminal-control/audit.ts';
import { createControlPlane, type ControlPlane } from '../src/terminal-control/control-service.ts';
import { FakeMonitor, FakeTerminals } from '../src/terminal-control/testing.ts';
import { buildNativeEnv, buildTerminalEnv } from '../src/terminal/env.ts';
import { FakePty } from '../src/terminal/fake-pty.ts';

const makeTemp = useTempDirs();
const ESC = '\u001b';
const FOLDER_KEY = 'd--fixture-app';
const PROMPT = `FIXTURE ${CANARY.controlPrompt}`;
const ANSWER = `FIXTURE ${CANARY.toolResult}`;
const NOTE = `FIXTURE ${CANARY.controlNote}`;
const WRONG_BEARER = `Bearer cawg_${CANARY.controlBearer.padEnd(43, 'x').slice(0, 43)}`;

const GRANT: ControlCreateGrantBody = {
  label: 'script',
  verbs: ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'],
  folders: [FOLDER_KEY],
  named: [],
  ttlSeconds: 3600,
  budgets: { maxChildren: 6, maxLive: 6, maxPrompts: 20, promptsPerMinute: 12 },
  allowUnpromptedChildren: false,
};

const iso = (offsetMs = 0): string => new Date(systemClock.now() + offsetMs).toISOString();

interface Rig {
  readonly root: string;
  readonly plane: ControlPlane;
  readonly terminals: FakeTerminals<FakePty>;
  finishTurn(name: string): void;
  /** Stops the plane and closes the log, so that everything is on disk. */
  close(): Promise<void>;
}

async function rig(): Promise<Rig> {
  const root = makeTemp('control-canary').path;
  const claudeHome = path.join(root, 'claude-home');
  const work = path.join(root, 'work', 'app');
  mkdirSync(claudeHome);
  mkdirSync(work, { recursive: true });
  writeFileSync(path.join(claudeHome, 'settings.json'), '{"permissions":{"defaultMode":"manual"}}\n');
  const logger = createLogger({
    file: path.join(root, 'runtime.log'),
    level: 'debug',
    rotate: false,
    clock: systemClock,
  });
  const terminals = new FakeTerminals({ clock: systemClock, createPty: (pid) => new FakePty({ pid }) });
  const monitor = new FakeMonitor();
  const sessionIdOf = (name: string): string =>
    `${(/(\d+)$/.exec(name)?.[1] ?? '0').padStart(8, '0')}-1111-4111-8111-111111111111`;
  const done = new Map<string, number>();
  const crs = (name: string): number => terminals.pty(name).writtenText.split('\r').length - 1;
  const plane = createControlPlane({
    clock: systemClock,
    logger,
    instanceDir: root,
    claudeHome,
    terminals: {
      create: async (folder) => {
        const { name } = await terminals.create({ folder });
        terminals.links.set(name, {
          status: 'linked',
          sessionId: sessionIdOf(name),
          registryStatus: 'idle',
          since: iso(-2000),
        });
        terminals.pty(name).emitData(`${ESC}[?2004h`);
        return { name };
      },
      get: (name) => terminals.get(name),
      liveCount: () => terminals.liveCount(),
      kill: (name) => terminals.kill(name),
      onChange: (listener) => terminals.onChange(listener),
    },
    config: { maxSessions: 8, args: [] },
    linker: terminals.links,
    monitor,
    folders: { find: (key) => Promise.resolve(key === FOLDER_KEY ? work : null) },
    registryStatus: (name) => Promise.resolve(crs(name) <= (done.get(name) ?? 0) ? 'idle' : 'busy'),
  });
  await plane.start();
  let closed = false;
  return {
    root,
    plane,
    terminals,
    finishTurn(name) {
      monitor.setTranscript(sessionIdOf(name), [
        { t: iso(), k: 'prompt', text: PROMPT },
        { t: iso(), k: 'say', text: ANSWER },
      ]);
      monitor.setSession(sessionIdOf(name), {
        state: { rule: 'S-8c', state: 'turn_ended', since: iso() },
        lastActivityAt: iso(),
      });
      done.set(name, crs(name));
      terminals.links.set(name, { registryStatus: 'idle' });
      monitor.changed();
    },
    async close() {
      if (closed) return;
      closed = true;
      await plane.stop();
      await logger.close();
    },
  };
}

/** Everything a thrown value could carry into a log or an answer. */
async function errorTextOf(work: () => unknown): Promise<string> {
  try {
    await work();
  } catch (error) {
    const own = error instanceof Error ? [error.message, error.stack ?? '', String(error.cause)] : [];
    return [...own, JSON.stringify(error)].join('\n');
  }
  throw new Error('the operation was expected to be refused');
}

const filesOf = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));

describe('TC-SEC-91 no prompt, note, answer or bearer in any log line, file or error (canary scan)', () => {
  it('holds after a run of every operation, the refused ones included', async () => {
    const r = await rig();
    const { plane, terminals } = r;
    plane.accessCodeMinted();
    await plane.setMode('on');
    const { bearer } = await plane.createScriptGrant(GRANT);
    const verdict = plane.verify(`Bearer ${bearer}`);
    if (!verdict.ok) throw new Error('the bearer was refused');
    expect(plane.verify(WRONG_BEARER).ok).toBe(false);
    const agent = plane.agent(verdict.principal);
    const signal = new AbortController().signal;
    const errors: string[] = [];

    const spawned = await agent.spawn({ prompt: PROMPT });
    const { name } = spawned;
    expect(terminals.pty(name).writtenText).toContain(PROMPT);
    errors.push(await errorTextOf(() => agent.prompt(name, { text: `${PROMPT} while busy` })));
    r.finishTurn(name);
    const answer = await agent.result(name, { turn: 'last' }, signal);
    // the answer is what the program asked for; it must not be anywhere else
    expect(answer.text).toBe(ANSWER);
    const next = { text: `${PROMPT} second`, key: 'k-1' };
    for (const hostile of [`${PROMPT}${ESC}[201~\r`, `!${PROMPT}`, `${PROMPT}\u0000`]) {
      errors.push(await errorTextOf(() => agent.prompt(name, { text: hostile })));
    }
    await agent.note(name, { text: NOTE, ttlSeconds: 1800 });
    errors.push(await errorTextOf(() => agent.prompt('ghost-1', { text: PROMPT })));
    const view = JSON.stringify(plane.view());
    plane.takeOver(name);
    errors.push(await errorTextOf(() => agent.prompt(name, next)));
    errors.push(await errorTextOf(() => agent.note(name, { text: NOTE, ttlSeconds: 1800 })));
    plane.pause();
    errors.push(await errorTextOf(() => agent.whoami()));
    const audit = JSON.stringify(await plane.audit(200));
    await r.close();

    // besides the settings file of the test and the marker of the temp folder, the plane and the logger wrote these two
    const files = filesOf(r.root).filter((file) => !file.endsWith('settings.json') && !file.endsWith('FIXTURE.md'));
    expect(files.map((file) => path.basename(file)).sort()).toEqual(['control.jsonl', 'runtime.log']);
    // TC-SEC-83: the bearer is in no file, the prompt, note and answer are in none either
    expect(scanFilesFor([r.root], [bearer, PROMPT, NOTE, ANSWER])).toEqual([]);
    expect(scanForCanaries([r.root], [])).toEqual([]);
    // a person sees the note of a session and nothing of a prompt or of the bearer
    expect(view).toContain(NOTE);
    for (const text of [view, audit, ...errors]) {
      expect(text).not.toContain(bearer);
      expect(text).not.toContain(CANARY.controlPrompt);
      expect(text).not.toContain(CANARY.toolResult);
      expect(text).not.toContain(CANARY.controlBearer);
    }
    for (const text of [audit, ...errors]) expect(text).not.toContain(CANARY.controlNote);
  }, 60_000);
});

describe('TC-SEC-83 the bearer of a grant reaches no child and no state (I11)', () => {
  const BEARER = `cawg_${'b'.repeat(43)}`;

  it('is removed from the environment of a session and of a native window, whatever terminal.envKeep says', () => {
    const inherited = { CAW_GRANT: BEARER, caw_grant: BEARER, PATH: 'FIXTURE', KEPT: 'k' };
    for (const keep of [[], ['CAW_GRANT', 'caw_grant']]) {
      const session = buildTerminalEnv(inherited, { keep, platform: 'win32', terminalName: 'app-1' });
      const native = buildNativeEnv(inherited, { keep, platform: 'win32' });
      const posix = buildTerminalEnv({ CAW_GRANT: BEARER, PATH: 'FIXTURE' }, { keep, platform: 'linux' });
      for (const env of [session, native, posix]) {
        expect(Object.values(env)).not.toContain(BEARER);
        expect(Object.keys(env).map((key) => key.toUpperCase())).not.toContain('CAW_GRANT');
      }
      expect(session['KEPT']).toBe('k');
    }
  });

  it('is stored as a hash only: the view and the grant list never give it back', async () => {
    const r = await rig();
    await r.plane.setMode('on');
    const { bearer, grant } = await r.plane.createScriptGrant(GRANT);
    expect(JSON.stringify(grant)).not.toContain(bearer);
    expect(JSON.stringify(r.plane.view())).not.toContain(bearer);
    await r.close();
    expect(scanFilesFor([r.root], [bearer, bearer.slice('cawg_'.length)])).toEqual([]);
  });
});

describe('TC-SEC-85 the audit holds metadata only, chained and rotated (I9)', () => {
  it('names a prompt by a fingerprint that is stable within one boot and differs in the next one', async () => {
    const lines: string[] = [];
    for (let boot = 0; boot < 2; boot += 1) {
      const r = await rig();
      await r.plane.setMode('on');
      const { bearer } = await r.plane.createScriptGrant(GRANT);
      const verdict = r.plane.verify(`Bearer ${bearer}`);
      if (!verdict.ok) throw new Error('the bearer was refused');
      const agent = r.plane.agent(verdict.principal);
      const { name } = await agent.spawn({ prompt: PROMPT });
      r.finishTurn(name);
      // a turn that just ended is not typed into at once: the session settles first
      const query = { until: ['ready' as const], timeoutMs: 30_000 };
      expect((await agent.wait(name, query, new AbortController().signal)).outcome).toBe('ready');
      await agent.prompt(name, { text: PROMPT });
      const prompts = (await r.plane.audit(200)).lines.filter((line) => line.verb === 'prompt' && line.fp !== null);
      // the prompt of the spawn and this one: two lines, one fingerprint
      expect(prompts).toHaveLength(2);
      expect(new Set(prompts.map((line) => line.fp)).size).toBe(1);
      lines.push(prompts[0]?.fp ?? '');
      await r.close();
    }
    expect(lines[0]).toMatch(/^[0-9a-f]{12}$/);
    expect(lines[1]).not.toBe(lines[0]);
  }, 60_000);

  it('keeps six older files at rotation, chains each line to the one before and shows a removed line', async () => {
    const dir = makeTemp('control-rotation').path;
    const audit = createControlAudit({ dir, clock: systemClock, maxBytes: 1024 });
    for (let line = 0; line < 60; line += 1) await audit.record({ verb: 'mode', outcome: 'on' });
    await audit.flush();
    const folder = path.join(dir, 'audit');
    const names = readdirSync(folder).sort();
    expect(names).toHaveLength(AUDIT_KEPT_FILES + 1);
    // oldest file first, the live one last
    const ordered = [
      ...names
        .filter((name) => name !== 'control.jsonl')
        .sort()
        .reverse(),
      'control.jsonl',
    ];
    const all = ordered.flatMap((name) => readFileSync(path.join(folder, name), 'utf8').split('\n').filter(Boolean));
    expect(brokenChainLines(all)).toEqual([]);
    expect(brokenChainLines(all.filter((_line, index) => index !== 3))).toEqual([3]);
  });
});
