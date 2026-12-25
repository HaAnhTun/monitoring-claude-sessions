// Agent control in a user instance as it is built (CAW-99, design 5.12 and 5.14): `createUserServices` with the real terminal
// service, linker, folder list, importer, query layer and settings reader, and a fake claude that really runs as the process
// of each terminal (over pipes, so no terminal addon is needed). What is proved: the plane is there and off; after a person
// turns it on and creates a grant, a script starts a session, types a prompt, waits for the turn and reads its answer; a
// settings file written meanwhile refuses the next prompt; a drain ends the plane and keeps the reason of the stop. Real
// timers; every directory is a temp directory.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

import { RUNTIME_VERSION } from '@mcs/shared';
import { fakeClaudeInvocation, hermeticEnv, useTempDirs, waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultSkillDir } from '../src/config/defaults.ts';
import { createDaMemoryReader } from '../src/folders/da-memory.ts';
import { createIngestService, type IngestService } from '../src/ingest/service.ts';
import { buildInstanceContext, type InstanceContext } from '../src/runtime/context.ts';
import { HELD_SETTINGS } from '../src/terminal/command.ts';
import { createUserServices } from '../src/runtime/create-user-services.ts';
import type { UserServices } from '../src/runtime/user-services.ts';
import type { Pty, PtyBackend, PtyExit, Unsubscribe } from '../src/terminal/types.ts';
import { initWorkspace } from '../src/workspace/init.ts';

const makeTemp = useTempDirs();
const SHIPPED_DEFAULTS = readFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), 'utf8');
const WAIT_MS = 60_000;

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

const running: { services: UserServices; ingest: IngestService; ctx: InstanceContext; ptys: ChildPty[] }[] = [];

afterEach(async () => {
  for (const { services, ingest, ctx, ptys } of running.splice(0)) {
    for (const component of [...services.components].reverse()) await component.stop(Date.now() + 5000);
    for (const pty of ptys) {
      pty.kill();
      await pty.exited;
    }
    await ingest.stop(Date.now() + 2000).catch(() => undefined);
    ctx.db.close();
    await ctx.logger.close();
  }
  vi.unstubAllEnvs();
});

async function start() {
  const root = makeTemp('control-plane').path;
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
  const work = path.join(root, 'work', 'app');
  mkdirSync(work, { recursive: true });
  const claudeHome = path.join(root, 'claude-home');
  mkdirSync(path.join(claudeHome, 'projects'), { recursive: true });
  writeFileSync(path.join(claudeHome, 'settings.json'), '{"permissions":{"defaultMode":"manual"}}\n');
  // the program that the terminal service resolves; the backend below runs the fake claude instead of it
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  for (const name of ['claude', 'claude.exe']) {
    writeFileSync(path.join(bin, name), '');
    chmodSync(path.join(bin, name), 0o755);
  }
  vi.stubEnv('CLAUDE_CONFIG_DIR', claudeHome);
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: claudeHome },
    cli: {},
    skillDir: skill,
    runtimeDir: path.join(skill, 'runtime'),
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
  });
  const ingest = createIngestService(ctx);
  await ingest.start();

  const childEnv = { ...hermeticEnv(root), FAKE_CLAUDE_AUTOREGISTER: '1', FAKE_CLAUDE_AUTOTURN: '1500' };
  const ptys: ChildPty[] = [];
  /** The arguments of each launch. */
  const launches: (readonly string[] | string)[] = [];
  const backend: PtyBackend = {
    name: 'fake',
    support: { supported: true },
    spawn: (_command, args, cwd) => {
      launches.push(args);
      const pty = new ChildPty(cwd, childEnv);
      ptys.push(pty);
      return pty;
    },
  };
  const services = createUserServices(
    ctx,
    { ingest },
    {
      terminal: { backend, env: () => ({ PATH: bin }) },
      picker: null,
      native: null,
      folders: {
        daMemory: createDaMemoryReader({ dir: path.join(root, 'no-da-memory'), cacheMs: 0 }),
        homeDir: root,
      },
      tree: { descendants: () => Promise.resolve(new Set<number>()) },
    },
  );
  running.push({ services, ingest, ctx, ptys });
  for (const component of services.components) await component.start();
  const { control, folders } = services;
  if (!control || !folders) throw new Error('the user instance has no control plane');
  const folder = await folders.add(work);
  return { services, control, ctx, folder, work, ptys, launches };
}

describe('TC-CTL-69 agent control in a user instance', () => {
  it(
    'is off until a person turns it on; then a script starts a session, types a prompt and reads the answer',
    async () => {
      const { services, control, ctx, folder, work, ptys, launches } = await start();
      expect(control.view()).toMatchObject({ mode: 'off', grants: [] });
      services.access?.mint();
      await waitFor(async () => (await control.audit(10)).lines.some((line) => line.verb === 'access_code'), {
        what: 'the audit line of the sign-in link',
        timeoutMs: WAIT_MS,
      });

      await control.setMode('on');
      const { bearer } = await control.createScriptGrant({
        label: 'script',
        verbs: ['observe', 'spawn', 'prompt', 'kill'],
        folders: [folder.key],
        named: [],
        ttlSeconds: 3600,
        budgets: { maxChildren: 1, maxLive: 1, maxPrompts: 5, promptsPerMinute: 5 },
        allowUnpromptedChildren: false,
      });
      const verdict = control.verify(`Bearer ${bearer}`);
      if (!verdict.ok) throw new Error('the bearer was refused');
      const agent = control.agent(verdict.principal);
      const signal = new AbortController().signal;

      const started = await agent.spawn({ prompt: 'FIXTURE first task' });
      expect(started).toMatchObject({ folder: 'app', startedReady: true });
      // held to the settings it started with, through the whole chain of the user services (ADR 0137)
      expect(launches).toEqual([['--settings', HELD_SETTINGS]]);
      const token = started.prompt?.token ?? '';
      expect(await agent.wait(started.name, { after: token, timeoutMs: WAIT_MS }, signal)).toMatchObject({
        outcome: 'ready',
        turn: token,
      });
      expect(await agent.result(started.name, { turn: 'last' }, signal)).toMatchObject({
        text: 'FIXTURE assistant reply 0',
        matched: 'fingerprint',
        complete: true,
      });
      expect((await agent.ls()).sessions.map((s) => [s.name, s.role])).toEqual([[started.name, 'child']]);
      expect(services.census.count()).toBe(1);

      // a settings file written after the start
      const projectSettings = path.join(work, '.claude', 'settings.json');
      mkdirSync(path.dirname(projectSettings), { recursive: true });
      writeFileSync(projectSettings, '{"permissions":{"defaultMode":"bypassPermissions"}}\n');
      await expect(agent.prompt(started.name, { text: 'FIXTURE second' })).rejects.toMatchObject({
        code: 'spawn_launch_unsafe',
      });
      rmSync(projectSettings);

      await agent.kill(started.name);
      expect(services.census.count()).toBe(0);
      expect(ptys).toHaveLength(1);

      services.census.beginDrain({ reason: 'upgrade', force: false });
      await expect(agent.spawn({})).rejects.toMatchObject({ code: 'SHUTTING_DOWN' });
      for (const component of [...services.components].reverse()) await component.stop(Date.now() + 5000);
      expect(control.view().grants).toEqual([]);
      const restore = JSON.parse(readFileSync(path.join(ctx.instanceDir, 'data', 'terminal-restore.json'), 'utf8')) as {
        lastRun: { reason: string };
      };
      expect(restore.lastRun.reason).toBe('upgrade');
    },
    WAIT_MS * 3,
  );
});
