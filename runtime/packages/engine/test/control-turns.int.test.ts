// The turns of agent control against a fake claude that really runs (CAW-98, design 5.9 to 5.11): the prompt core types into its
// input, it writes the registry entry and the transcript a real client writes, and the real linker, importer, lifecycle and
// query layer read them. What is proved: a fresh child is ready on the registry alone; after a typed prompt the watcher reports
// `ready` only once the monitor saw that turn end, and `result` answers that turn; a dialog blocks and takes no text; an ESC
// ends a turn; a new session id ends a wait with `replaced`; and a prompt that would run a command is typed nowhere. The fake
// runs on pipes, not on a pseudo console, so this needs no terminal addon. Real timers; every directory is a temp directory.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

import { RUNTIME_VERSION, type ControlWaitResponse } from '@mcs/shared';
import { fakeClaudeInvocation, hermeticEnv, parseFakeLog, useTempDirs, waitFor, type FakeLogEntry } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultSkillDir } from '../src/config/defaults.ts';
import { onCommitted } from '../src/db/write.ts';
import { createRegistrySnapshot } from '../src/external/registry.ts';
import { createIngestService, type IngestService } from '../src/ingest/service.ts';
import { createTerminalLinker } from '../src/link/linker.ts';
import type { TerminalLinker } from '../src/link/types.ts';
import { buildInstanceContext, type InstanceContext } from '../src/runtime/context.ts';
import type { MonitorPort } from '../src/terminal-control/monitor-port.ts';
import { VERIFIED_PROMPT_PROFILE } from '../src/terminal-control/prompt-profile.ts';
import { readResult } from '../src/terminal-control/result.ts';
import { submitPrompt } from '../src/terminal-control/submit.ts';
import { createTurnWatcher, type SubmittedTurn, type WaitSpec } from '../src/terminal-control/turn-watcher.ts';
import { FakeTerminals } from '../src/terminal/testing.ts';
import type { Pty, PtyExit, Unsubscribe } from '../src/terminal/types.ts';
import { TranscriptError } from '../src/transcript/window.ts';
import { initWorkspace } from '../src/workspace/init.ts';

const makeTemp = useTempDirs();
const SHIPPED_DEFAULTS = readFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), 'utf8');
const WAIT_MS = 60_000;
const ESC = String.fromCharCode(27);

/** The fake claude as the process of a terminal, over pipes. */
class ChildPty implements Pty {
  readonly pid: number;
  readonly spawnedPid: number;
  readonly started: Promise<{ readonly pid: number }>;
  readonly exited: Promise<void>;
  readonly #child: ChildProcessByStdio<Writable, Readable, null>;
  readonly #data = new Set<(chunk: Buffer) => void>();
  readonly #exits = new Set<(exit: PtyExit) => void>();
  #held: Buffer[] = [];

  constructor(cwd: string, env: Record<string, string>) {
    const { file, args } = fakeClaudeInvocation();
    this.#child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.pid = this.#child.pid ?? 0;
    this.spawnedPid = this.pid;
    this.started = Promise.resolve({ pid: this.pid });
    this.#child.stdin.on('error', () => undefined);
    this.#child.stdout.on('data', (chunk: Buffer) => {
      if (this.#data.size === 0) this.#held.push(chunk);
      for (const listener of this.#data) listener(chunk);
    });
    this.exited = new Promise((resolve) => {
      this.#child.once('close', (code) => {
        for (const listener of this.#exits) listener({ code });
        resolve();
      });
    });
  }

  onData(listener: (chunk: Buffer) => void): Unsubscribe {
    this.#data.add(listener);
    for (const chunk of this.#held.splice(0)) listener(chunk);
    return () => {
      this.#data.delete(listener);
    };
  }

  onExit(listener: (exit: PtyExit) => void): Unsubscribe {
    this.#exits.add(listener);
    return () => {
      this.#exits.delete(listener);
    };
  }

  write(data: string | Uint8Array): void {
    this.#child.stdin.write(data);
  }

  resize(): void {
    // Pipes have no size.
  }

  kill(): void {
    this.#child.kill('SIGKILL');
  }
}

const services: IngestService[] = [];
const linkers: TerminalLinker[] = [];
const contexts: InstanceContext[] = [];
const processes: ChildPty[] = [];

afterEach(async () => {
  for (const pty of processes.splice(0)) {
    pty.kill();
    await pty.exited;
  }
  for (const linker of linkers.splice(0)) await linker.stop();
  for (const service of services.splice(0)) await service.stop(Date.now() + 2000).catch(() => undefined);
  for (const ctx of contexts.splice(0)) {
    ctx.db.close();
    // the log file of the workspace is open until the logger is closed; Windows cannot delete the folder before that
    await ctx.logger.close();
  }
  vi.unstubAllEnvs();
});

const fingerprint = (text: string): string =>
  createHmac('sha256', 'control-turns').update(text.replace(/\r\n?/g, '\n').trim(), 'utf8').digest('hex').slice(0, 12);

/** The query layer as the port of the plane. */
function monitorOf(ctx: InstanceContext): MonitorPort {
  return {
    session(sessionId) {
      try {
        return ctx.queries.getSession(ctx.scope, sessionId);
      } catch {
        return null;
      }
    },
    async window(query, signal) {
      try {
        return await ctx.queries.window(ctx.scope, query, signal);
      } catch (error) {
        if (error instanceof TranscriptError) return null;
        throw error;
      }
    },
    onChange: (listener) => onCommitted(ctx.db, listener),
  };
}

/** A real instance, a terminal that runs the fake claude, its link and the watcher over them. */
async function start() {
  const root = makeTemp('control-turns').path;
  const skill = path.join(root, 'skill');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(path.join(skill, 'runtime'), { recursive: true });
  writeFileSync(path.join(skill, 'config', 'defaults.json'), SHIPPED_DEFAULTS);
  writeFileSync(
    path.join(skill, 'runtime', 'defaults.json'),
    `${JSON.stringify({ schema_version: 1, import: { discoveryIntervalMs: 1000 }, lifecycle: { registryPollMs: 1000 } })}\n`,
  );
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  const { ws } = await initWorkspace({ repo, name: 'Demo', slug: 'demo', kind: 'user' });
  const folder = path.join(root, 'work', 'app');
  mkdirSync(folder, { recursive: true });
  const claudeHome = path.join(root, 'claude-home');
  mkdirSync(path.join(claudeHome, 'projects'), { recursive: true });
  vi.stubEnv('CLAUDE_CONFIG_DIR', claudeHome);
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: claudeHome },
    cli: {},
    skillDir: skill,
    runtimeDir: path.join(skill, 'runtime'),
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
  });
  contexts.push(ctx);
  const service = createIngestService(ctx);
  services.push(service);
  await service.start();
  const linker = createTerminalLinker({
    registry: createRegistrySnapshot({ claudeHome, pidAlive: () => true, now: () => Date.now(), memoMs: 0 }),
    tree: { descendants: () => Promise.resolve(new Set<number>()) },
    clock: ctx.clock,
    config: ctx.config.runtime.projects,
    sessionKnown: (sessionId) => ctx.queries.resumeFacts(ctx.scope, sessionId) !== null,
    sessionsSince: () => [],
    hintSession: (sessionId) => {
      service.hintSession(sessionId);
    },
    logger: ctx.logger,
  });
  linkers.push(linker);

  const logPath = path.join(root, 'fake.log');
  const env = {
    ...hermeticEnv(root),
    FAKE_CLAUDE_LOG: logPath,
    FAKE_CLAUDE_AUTOREGISTER: '1',
    FAKE_CLAUDE_AUTOTURN: '1500',
  };
  const terminals = new FakeTerminals({
    clock: ctx.clock,
    createPty: () => {
      const pty = new ChildPty(folder, env);
      processes.push(pty);
      return pty;
    },
  });
  const spawnedAtMs = Date.now();
  const { name, pid } = await terminals.create({ folder });
  linker.track({ name, pid, cwd: folder, spawnedAtMs, resumeSessionId: null, fork: false, nameToken: null });
  linker.start();
  const watcher = createTurnWatcher({
    clock: ctx.clock,
    monitor: monitorOf(ctx),
    linker,
    terminals,
    profile: VERIFIED_PROMPT_PROFILE,
  });
  const session = terminals.get(name);
  if (session === undefined) throw new Error('no session');

  const registryStatus = async (): Promise<string | null> => {
    await linker.tick();
    return linker.link(name)?.registryStatus ?? null;
  };
  const wait = (over: Partial<WaitSpec> = {}): Promise<ControlWaitResponse> =>
    watcher.waitFor({ name, timeoutMs: WAIT_MS, ...over }, new AbortController().signal);
  let sequence = 0;
  const submit = async (text: string): Promise<SubmittedTurn> => {
    const turn = {
      token: `pt_${String((sequence += 1))}_${fingerprint(text)}`,
      submittedAt: ctx.clock.now(),
      fingerprint: fingerprint(text),
      baseline: watcher.baseline(name),
    };
    await submitPrompt({
      target: session,
      text,
      profile: VERIFIED_PROMPT_PROFILE,
      clock: ctx.clock,
      registryStatus,
      turnStarted: () => watcher.turnStarted(name, turn),
    });
    watcher.noteSubmitted(name, turn);
    return turn;
  };
  const read = (turn: SubmittedTurn) =>
    readResult({
      monitor: monitorOf(ctx),
      sessionId: linker.link(name)?.sessionId ?? '',
      turn,
      turnEnded: () => {
        const status = linker.link(name)?.registryStatus;
        return status !== 'busy' && status !== 'waiting';
      },
      fingerprint,
      clock: ctx.clock,
      signal: new AbortController().signal,
    });
  const log = (): FakeLogEntry[] => (existsSync(logPath) ? parseFakeLog(readFileSync(logPath, 'utf8')) : []);
  /** What a test types as itself, outside the input guard of a person. */
  const type = (text: string): void => {
    session.write(text, 'control');
  };
  const stdinBytes = (): string =>
    log()
      .filter((entry) => entry.ev === 'stdin')
      .map((entry) => String(entry['hex']))
      .join('');
  const turnsTyped = (): number => log().filter((entry) => entry['name'] === 'turn').length;

  await waitFor(() => linker.link(name)?.registryStatus === 'idle', { what: 'the link', timeoutMs: WAIT_MS });
  return { name, watcher, linker, terminals, submit, wait, read, type, stdinBytes, turnsTyped };
}

describe('TC-CTL-54 the turns of typed prompts over a running fake claude', () => {
  it(
    'a fresh child is ready, a typed prompt ends in `ready` and `result` answers that turn, and no command is typed',
    async () => {
      const rig = await start();
      expect(await rig.wait()).toMatchObject({ outcome: 'ready', state: { readiness: 'ready', rule: null } });

      const first = await rig.submit('FIXTURE first task\nwith a second line');
      expect(await rig.wait({ after: first.token })).toMatchObject({ outcome: 'ready', turn: first.token });
      const one = await rig.read(first);
      expect(one).toMatchObject({
        trust: 'untrusted-transcript-text',
        text: 'FIXTURE assistant reply 0',
        matched: 'fingerprint',
        complete: true,
        truncated: false,
        toolCalls: 0,
        errors: 0,
      });

      const second = await rig.submit('FIXTURE second task');
      expect((await rig.wait({ after: second.token })).outcome).toBe('ready');
      const two = await rig.read(second);
      expect(two).toMatchObject({ text: 'FIXTURE assistant reply 1', matched: 'fingerprint', complete: true });
      expect(two.tokens.delta).toBe(120);

      // the security requirement of spike B: `!` runs a shell command without asking and `/` a command of the client
      const typed = rig.stdinBytes();
      for (const text of ['!echo FIXTURE', '  \n !echo FIXTURE', '/clear', ' /exit']) {
        await expect(rig.submit(text), JSON.stringify(text)).rejects.toMatchObject({
          code: 'prompt_invalid',
          details: [{ path: 'text', issue: 'leading_mode' }],
        });
      }
      expect(rig.stdinBytes()).toBe(typed);
      expect(rig.turnsTyped()).toBe(2);
    },
    WAIT_MS * 3,
  );

  it(
    'a dialog blocks and takes no text, ESC ends a turn, a new session id ends a wait with `replaced`, an exit with `ended`',
    async () => {
      const rig = await start();
      await rig.wait();
      rig.type('/autoturn perm\r');
      const asked = await rig.submit('FIXTURE needs a permission');
      expect(await rig.wait({ after: asked.token })).toMatchObject({
        outcome: 'blocked',
        state: { readiness: 'blocked', reason: 'permission' },
      });
      // type only while the registry says idle: at a dialog a CR would answer it
      const typed = rig.stdinBytes();
      await expect(rig.submit('FIXTURE while blocked')).rejects.toMatchObject({ code: 'session_blocked' });
      expect(rig.stdinBytes()).toBe(typed);
      rig.type('/approve\r');
      // the dialog stands until the fake has read the key: only `ready` is asked for
      expect((await rig.wait({ after: asked.token, until: ['ready'] })).outcome).toBe('ready');

      rig.type('/autoturn on 600000\r');
      const long = await rig.submit('FIXTURE never ends by itself');
      // the registry is ahead of the importer for a moment; once the prompt is imported both say that a turn runs
      await waitFor(() => rig.watcher.evaluate(rig.name).readiness.readiness === 'busy', {
        what: 'a busy session',
        timeoutMs: WAIT_MS,
      });
      await expect(rig.submit('FIXTURE while busy')).rejects.toMatchObject({ code: 'session_busy' });
      rig.type(ESC);
      expect((await rig.wait({ after: long.token })).outcome).toBe('ready');
      expect(await rig.read(long)).toMatchObject({ text: '', complete: true, matched: 'fingerprint' });

      const replaced = rig.wait({ until: ['blocked'] });
      rig.type('/rewrite-id dddd4444-4444-4444-8444-44444444dddd\r');
      expect((await replaced).outcome).toBe('replaced');
      const ended = rig.wait({ until: ['blocked'] });
      rig.type('/exit\r');
      expect((await ended).outcome).toBe('ended');
    },
    WAIT_MS * 3,
  );
});
