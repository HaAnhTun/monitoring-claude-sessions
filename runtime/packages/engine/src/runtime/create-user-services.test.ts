// The real user services (CAW-31, design 06 1.7, design 02 9, design 03 7.3, ADR 0091, 0093, 0094): what `createUserServices` builds
// for a user instance and how it starts and stops. The context is a real one over a temp workspace; the terminal service is either
// the real one over a scripted pseudo terminal or a script, and the folder dialog and the DA memory of the person are never touched.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { RUNTIME_VERSION } from '@mcs/shared';
import { homeDocsOf } from '@mcs/shared/customize';
import { BUILTIN_PANELS, panelTypeId } from '@mcs/shared/layout';
import { ACCESS_CODE_RE } from '@mcs/shared/protocol';
import { FakeClock, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultSkillDir } from '../config/defaults.ts';
import { createDaMemoryReader } from '../folders/da-memory.ts';
import type { LogFields, LogLevel, Logger } from '../log/logger.ts';
import { hostPlatform } from '../platform/host.ts';
import { FakePtyBackend } from '../terminal/fake-pty.ts';
import type { FolderPickerPort } from '../terminal/folder-picker.ts';
import type { NativeTerminal } from '../terminal/native-terminal.ts';
import type { TerminalService } from '../terminal/manager.ts';
import type { SweepResult } from '../terminal/types.ts';
import { initWorkspace } from '../workspace/init.ts';
import { buildInstanceContext, type InstanceContext } from './context.ts';
import { createUserServices, type CreateUserServicesOptions } from './create-user-services.ts';
import type { RuntimeComponent } from './instance-runtime.ts';
import type { UserServices } from './user-services.ts';

const makeTemp = useTempDirs();
const NOW = Date.UTC(2026, 9, 11, 14, 5, 7);
const ID = '11111111-1111-4111-8111-111111111111';
const SHIPPED_DEFAULTS = readFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), 'utf8');
const TOKEN = 'ab'.repeat(32);

interface Logged {
  readonly level: LogLevel;
  readonly event: string;
  readonly fields: LogFields;
}

function fakeLogger(): { logger: Logger; calls: Logged[] } {
  const calls: Logged[] = [];
  const record =
    (level: LogLevel) =>
    (event: string, fields?: LogFields): void => {
      calls.push({ level, event, fields: fields ?? {} });
    };
  const logger: Logger = {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
    stats: { droppedFields: 0, rotations: 0, rotateFailures: 0, writeFailures: 0 },
    close: () => Promise.resolve(),
  };
  return { logger, calls };
}

const contexts: InstanceContext[] = [];
const started: UserServices[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const services of started.splice(0)) {
    for (const component of [...services.components].reverse()) await component.stop(Number.MAX_SAFE_INTEGER);
  }
  for (const ctx of contexts.splice(0)) ctx.db.close();
});

interface Env {
  readonly root: string;
  readonly ctx: InstanceContext;
  readonly calls: Logged[];
  readonly ingest: { hintSession: ReturnType<typeof vi.fn<(id: string) => void>> };
}

async function makeEnv(o: { terminal?: Readonly<Record<string, unknown>> } = {}): Promise<Env> {
  const root = makeTemp('user-services').path;
  const skill = path.join(root, 'skill');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(path.join(skill, 'runtime'), { recursive: true });
  writeFileSync(path.join(skill, 'config', 'defaults.json'), SHIPPED_DEFAULTS);
  writeFileSync(path.join(skill, 'runtime', 'defaults.json'), '{"schema_version": 1}\n');
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  const clock = new FakeClock(NOW);
  const { ws } = await initWorkspace({ repo, name: 'Demo', slug: 'demo', clock, newId: () => ID, kind: 'user' });
  if (o.terminal !== undefined) {
    writeFileSync(path.join(ws.dir, 'runtime.json'), JSON.stringify({ schema_version: 1, terminal: o.terminal }));
  }
  const { logger, calls } = fakeLogger();
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: path.join(root, 'claude-home') },
    cli: {},
    skillDir: skill,
    runtimeDir: path.join(skill, 'runtime'),
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
    clock,
    logger,
    processInfo: { pid: 4_000_001 },
  });
  contexts.push(ctx);
  return { root, ctx, calls, ingest: { hintSession: vi.fn<(id: string) => void>() } };
}

/** Options that keep the services inside the test: a scripted pseudo terminal, no folder dialog, no DA memory of the person. */
function inside(env: Env, over: CreateUserServicesOptions = {}, defaultPicker = false): CreateUserServicesOptions {
  return {
    terminal: { backend: new FakePtyBackend(), env: () => ({}) },
    ...(defaultPicker ? {} : { picker: null }),
    folders: {
      daMemory: createDaMemoryReader({ dir: path.join(env.root, 'no-da-memory'), cacheMs: 0 }),
      homeDir: env.root,
    },
    ...over,
  };
}

function build(env: Env, over: CreateUserServicesOptions = {}, defaultPicker = false): UserServices {
  const services = createUserServices(env.ctx, { ingest: env.ingest }, inside(env, over, defaultPicker));
  started.push(services);
  return services;
}

async function startAll(services: UserServices): Promise<void> {
  for (const component of services.components) await component.start();
}

function component(services: UserServices, name: string): RuntimeComponent {
  const found = services.components.find((c) => c.name === name);
  if (found === undefined) throw new Error(`no component ${name}`);
  return found;
}

/** A terminal service that is a script: every call is counted, nothing starts. */
function scripted(over: Partial<TerminalService> = {}): TerminalService & { calls: string[] } {
  const calls: string[] = [];
  const note =
    <T>(name: string, value: T) =>
    (): T => {
      calls.push(name);
      return value;
    };
  return {
    calls,
    status: () => ({
      supported: true,
      reason: null,
      backend: 'fake',
      claude: { found: true, kind: 'exe', display: null },
      sessions: 0,
      maxSessions: 8,
      conptyDll: false,
    }),
    create: () => Promise.reject(new Error('not scripted')),
    list: () => [],
    get: () => undefined,
    kill: () => Promise.resolve(false),
    killAll: note('killAll', Promise.resolve()),
    liveCount: note('liveCount', 3),
    beginDrain: note('beginDrain', undefined),
    onChange: () => () => undefined,
    claudePids: () => Promise.resolve([]),
    sweepOrphans: note('sweepOrphans', Promise.resolve({ files: 0, killed: 0, skipped: 0 })),
    shutdown: note('shutdown', Promise.resolve()),
    emergencyKillSync: note('emergencyKillSync', undefined),
    ...over,
  };
}

class FakeProcess {
  readonly listeners = new Set<() => void>();
  on(event: 'exit', listener: () => void): this {
    expect(event).toBe('exit');
    this.listeners.add(listener);
    return this;
  }
  off(event: 'exit', listener: () => void): this {
    expect(event).toBe('exit');
    this.listeners.delete(listener);
    return this;
  }
  exit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

describe('what createUserServices builds', () => {
  it('a census, the minter, the whole access service, the terminal host, the folder service, the control plane, the store and five components', async () => {
    const env = await makeEnv();
    const services = build(env);
    expect(services.access).not.toBeNull();
    expect(services.accessService).toBe(services.access);
    expect(services.terminal).not.toBeNull();
    expect(services.folders).not.toBeNull();
    expect(services.customize).not.toBeNull();
    expect(services.components.map((c) => c.name)).toEqual([
      'folders',
      'terminal-link',
      'customize',
      'terminal',
      'control',
    ]);
    expect(services.census.count()).toBe(0);
    expect(services.census.sessions(10)).toEqual([]);
  });

  it('is the factory of RuntimeFactories: it takes the context and the services of the runtime', async () => {
    const env = await makeEnv();
    const factory: (ctx: InstanceContext, services: { ingest: Env['ingest'] }) => UserServices = (ctx, services) =>
      createUserServices(ctx, services, inside(env));
    started.push(factory(env.ctx, { ingest: env.ingest }));
    expect(started).toHaveLength(1);
  });

  it('mints a one-use access code for the control op and takes it back as a session credential', async () => {
    const env = await makeEnv();
    const services = build(env);
    const minted = services.access?.mint();
    expect(minted?.code).toMatch(ACCESS_CODE_RE);
    expect(minted?.ttlSeconds).toBe(120);
    const code = minted?.code ?? '';
    const outcome = services.accessService?.exchange(code);
    expect(outcome?.ok).toBe(true);
    expect(services.accessService?.exchange(code)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('does not apply the fake-terminals hook itself: the server wraps the census once', async () => {
    vi.stubEnv('MCS_TEST', '1');
    vi.stubEnv('MCS_TEST_FAKE_TERMINALS', '3');
    const env = await makeEnv();
    expect(build(env).census.count()).toBe(0);
  });

  it('gives the host the picker it is told to, none by default where there is no dialog, and the fake one under the test hook', async () => {
    const env = await makeEnv();
    const fake: FolderPickerPort = { pick: () => Promise.resolve(null) };
    expect(build(env, { picker: fake }).terminal?.picker).toBe(fake);
    expect(build(env, { picker: null }).terminal?.picker).toBeNull();
    const hooked = build(
      env,
      { env: { MCS_TEST: '1', MCS_TEST_FOLDER_PICKER: path.join(env.root, 'fake-picker.mjs') } },
      true,
    );
    expect(hooked.terminal?.picker).not.toBeNull();
    // without the hook and off Windows there is no dialog; on Windows the real one is the default
    const plain = build(env, { env: {} }, true);
    expect(plain.terminal?.picker === null).toBe(hostPlatform !== 'win32');
  });

  it('CAW-145 hands the host the native launcher it is told to, and builds the real one by default', async () => {
    const env = await makeEnv();
    const open = vi.fn<NativeTerminal['open']>(() => Promise.resolve('console'));
    const native: NativeTerminal = { capabilities: () => ({ available: true, via: 'console' }), open };
    // with a launcher the host plans the resume first: the session is unknown to this empty monitor
    const wired = build(env, { native });
    await expect(wired.terminal?.openNative({ sessionId: ID, fork: false })).rejects.toMatchObject({
      code: 'session_not_found',
    });
    expect(open).not.toHaveBeenCalled();
    // without one there is nothing to open a window with
    const none = build(env, { native: null });
    await expect(none.terminal?.openNative({ sessionId: ID, fork: false })).rejects.toMatchObject({
      code: 'terminal_unavailable',
    });
    expect(none.terminal?.capabilities()).not.toHaveProperty('nativeOpen');
    // by default the launcher exists for the platform: the scripted environment holds no claude, so the terminal is unavailable
    const plain = build(env, { terminal: { backend: new FakePtyBackend(), env: () => ({}), platform: 'win32' } });
    expect(plain.terminal?.capabilities()).toMatchObject({ available: false });
    expect(plain.terminal?.capabilities()).not.toHaveProperty('nativeOpen');
  });

  it('answers the capabilities of the terminal service it made (a scripted backend that is unsupported is unavailable)', async () => {
    const env = await makeEnv();
    const services = build(env, {
      terminal: {
        backend: new FakePtyBackend({ support: { supported: false, reason: 'native-missing' } }),
        env: () => ({}),
      },
    });
    expect(services.terminal?.capabilities()).toMatchObject({ available: false, reason: 'addon_missing' });
  });
});

describe('the control token as a Bearer value (design 02 A1)', () => {
  const tokenFile = (env: Env): string => path.join(env.ctx.instanceDir, 'run', 'control.token');

  it('is false while run/control.token does not exist, true once boot wrote it, and follows a new token', async () => {
    const env = await makeEnv();
    const services = build(env);
    const access = services.accessService;
    expect(access?.verifyBearer(`Bearer ${TOKEN}`)).toBe(false);
    mkdirSync(path.dirname(tokenFile(env)), { recursive: true });
    writeFileSync(tokenFile(env), `${TOKEN}\n`);
    expect(access?.verifyBearer(`Bearer ${TOKEN}`)).toBe(true);
    expect(access?.verifyBearer(`Bearer ${'cd'.repeat(32)}`)).toBe(false);
    const next = 'ef'.repeat(32);
    writeFileSync(tokenFile(env), `${next}\n`);
    expect(access?.verifyBearer(`Bearer ${next}`)).toBe(true);
    expect(access?.verifyBearer(`Bearer ${TOKEN}`)).toBe(false);
  });

  it('refuses a file that is not a token (wrong shape, too large)', async () => {
    const env = await makeEnv();
    const access = build(env).accessService;
    mkdirSync(path.dirname(tokenFile(env)), { recursive: true });
    writeFileSync(tokenFile(env), 'not-a-token\n');
    expect(access?.verifyBearer('Bearer not-a-token')).toBe(false);
    writeFileSync(tokenFile(env), `${TOKEN}\n${'x'.repeat(8000)}`);
    expect(access?.verifyBearer(`Bearer ${TOKEN}`)).toBe(false);
  });

  it('takes a token source from the options instead of the file (tests)', async () => {
    const env = await makeEnv();
    const access = build(env, { controlToken: () => TOKEN }).accessService;
    expect(access?.verifyBearer(`Bearer ${TOKEN}`)).toBe(true);
  });
});

describe('the terminal component: start', () => {
  it('sweeps the registry of a dead run once at start (a stale file of another owner goes)', async () => {
    const env = await makeEnv();
    const dir = path.join(env.ctx.mcsHome, 'terminals');
    mkdirSync(dir, { recursive: true });
    const stale = path.join(dir, '99999-1.json');
    writeFileSync(stale, 'this is not a registry file');
    const services = build(env);
    expect(existsSync(stale)).toBe(true);
    await startAll(services);
    expect(existsSync(stale)).toBe(false);
  });

  it('registers the exit hook before the sweep, and the hook ends every process synchronously', async () => {
    const env = await makeEnv();
    const service = scripted();
    const proc = new FakeProcess();
    const services = build(env, { terminalService: service, exitHook: proc });
    expect(proc.listeners.size).toBe(0);
    await component(services, 'terminal').start();
    expect(proc.listeners.size).toBe(1);
    expect(service.calls).toEqual(['sweepOrphans']);
    proc.exit();
    expect(service.calls).toContain('emergencyKillSync');
  });

  it('waits for the sweep at most the budget (10 s) and then goes on; the late sweep is not awaited', async () => {
    const env = await makeEnv();
    vi.useFakeTimers();
    const service = scripted({ sweepOrphans: () => new Promise<SweepResult>(() => undefined) });
    const services = build(env, { terminalService: service, exitHook: new FakeProcess() });
    let done = false;
    const starting = Promise.resolve(component(services, 'terminal').start()).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(9999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await starting;
    expect(done).toBe(true);
    expect(env.calls.some((c) => c.level === 'warn' && c.event === 'terminal_sweep_budget')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts also when the sweep fails: a registry that cannot be swept must not keep the app down', async () => {
    const env = await makeEnv();
    const service = scripted({ sweepOrphans: () => Promise.reject(new Error('disk')) });
    const services = build(env, { terminalService: service, exitHook: new FakeProcess() });
    await expect(component(services, 'terminal').start()).resolves.toBeUndefined();
    expect(env.calls.some((c) => c.event === 'terminal_sweep_failed')).toBe(true);
    // the text of the error is never logged
    expect(JSON.stringify(env.calls)).not.toContain('disk');
  });

  it('starts the folder service and the linker as their own components', async () => {
    const env = await makeEnv();
    const services = build(env);
    await component(services, 'folders').start();
    await component(services, 'terminal-link').start();
    const list = await services.folders?.list();
    expect(list).toBeDefined();
  });
});

describe('the terminal component: stop', () => {
  it('shuts the terminal service down once, takes the exit hook off and closes the host', async () => {
    const env = await makeEnv();
    // after a clean shutdown the service counts no process
    const service = scripted({ liveCount: () => 0 });
    const proc = new FakeProcess();
    const services = build(env, { terminalService: service, exitHook: proc });
    await component(services, 'terminal').start();
    await component(services, 'terminal').stop(NOW + 5000);
    expect(service.calls.filter((c) => c === 'shutdown')).toHaveLength(1);
    // a second stop is harmless: the terminal service's own shutdown is idempotent and the hook is already off
    await expect(component(services, 'terminal').stop(NOW + 5000)).resolves.toBeUndefined();
    expect(proc.listeners.size).toBe(0);
    proc.exit();
    expect(service.calls).not.toContain('emergencyKillSync');
  });

  it('CAW-156 keeps the exit hook while the shutdown runs: an exit in the middle of it still ends every process', async () => {
    const env = await makeEnv();
    let finish: () => void = () => undefined;
    // one promise for every call, as the real shutdown is idempotent
    const ended = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let left = 1;
    const service = scripted({
      shutdown: () =>
        ended.then(() => {
          left = 0;
        }),
      liveCount: () => left,
    });
    const proc = new FakeProcess();
    const services = build(env, { terminalService: service, exitHook: proc });
    await component(services, 'terminal').start();
    const stopping = component(services, 'terminal').stop(NOW + 5000);
    proc.exit();
    finish();
    await stopping;
    expect(service.calls).toContain('emergencyKillSync');
    expect(proc.listeners.size).toBe(0);
  });

  it.each([
    ['the shutdown left a process it could not end (a lost session)', () => Promise.resolve()],
    ['the shutdown failed', () => Promise.reject(new Error('stuck'))],
  ] as const)('CAW-156 leaves the exit hook on when %s', async (_label, outcome) => {
    const env = await makeEnv();
    // only the first call has the outcome: the stop of the clean-up afterwards resolves
    const shutdown = vi.fn<TerminalService['shutdown']>(() => Promise.resolve()).mockImplementationOnce(outcome);
    const service = scripted({ shutdown, liveCount: () => 1 });
    const proc = new FakeProcess();
    const services = build(env, { terminalService: service, exitHook: proc });
    await component(services, 'terminal').start();
    await Promise.resolve(component(services, 'terminal').stop(NOW + 5000)).catch(() => undefined);
    expect(proc.listeners.size).toBe(1);
    proc.exit();
    expect(service.calls).toContain('emergencyKillSync');
  });
});

describe('the restore list (ADR 0113)', () => {
  const fileOf = (env: Env): string => path.join(env.ctx.instanceDir, 'data', 'terminal-restore.json');
  const read = (env: Env): { running: boolean; lastRun: { reason: string } | null } =>
    JSON.parse(readFileSync(fileOf(env), 'utf8')) as { running: boolean; lastRun: { reason: string } | null };

  it('opens a run after the sweep and then listens to the terminals', async () => {
    const env = await makeEnv();
    const seen: string[] = [];
    const service = scripted({
      sweepOrphans: () => {
        seen.push(`sweep, file ${String(existsSync(fileOf(env)))}`);
        return Promise.resolve({ files: 0, killed: 0, skipped: 0 });
      },
      onChange: () => {
        seen.push(`listen, file ${String(existsSync(fileOf(env)))}`);
        return () => undefined;
      },
    });
    const services = build(env, { terminalService: service, exitHook: new FakeProcess() });
    // the host listens from the start on
    seen.length = 0;
    await component(services, 'terminal').start();
    expect(seen).toEqual(['sweep, file false', 'listen, file true']);
    expect(read(env).running).toBe(true);
    await expect(services.terminal?.restore?.list()).resolves.toMatchObject({ available: true, policy: 'ask' });
  });

  it('a stop that no drain came before closes the run as signal, before the sessions are ended', async () => {
    const env = await makeEnv();
    let atShutdown: unknown;
    const service = scripted({
      liveCount: () => 0,
      shutdown: () => {
        atShutdown = read(env);
        return Promise.resolve();
      },
    });
    const services = build(env, { terminalService: service, exitHook: new FakeProcess() });
    await component(services, 'terminal').start();
    await component(services, 'terminal').stop(NOW + 5000);
    expect(atShutdown).toMatchObject({ running: false, lastRun: { reason: 'signal' } });
    expect(read(env)).toMatchObject({ running: false, lastRun: { reason: 'signal' } });
  });

  it('records the reason of the drain that the census was told', async () => {
    const env = await makeEnv();
    const services = build(env, { terminalService: scripted({ liveCount: () => 0 }), exitHook: new FakeProcess() });
    await component(services, 'terminal').start();
    services.census.beginDrain({ reason: 'upgrade', force: false });
    await component(services, 'terminal').stop(NOW + 5000);
    expect(read(env).lastRun).toMatchObject({ reason: 'upgrade' });
  });

  it('the policy off makes no service and touches no file', async () => {
    const env = await makeEnv({ terminal: { restore: 'off' } });
    const services = build(env);
    await startAll(services);
    expect(services.terminal?.restore).toBeNull();
    for (const c of [...services.components].reverse()) await c.stop(NOW + 5000);
    expect(existsSync(fileOf(env))).toBe(false);
  });

  it('a host without a terminal backend has none and touches no file', async () => {
    const env = await makeEnv();
    const services = build(env, {
      terminal: {
        backend: new FakePtyBackend({ support: { supported: false, reason: 'native-missing' } }),
        env: () => ({}),
      },
    });
    await startAll(services);
    expect(services.terminal?.restore).toBeNull();
    expect(existsSync(fileOf(env))).toBe(false);
  });
});

describe('TC-CTL-69 agent control in the user services (CAW-99)', () => {
  const auditFile = (env: Env): string => path.join(env.ctx.instanceDir, 'audit', 'control.jsonl');
  const verbs = async (services: UserServices): Promise<string[]> =>
    ((await services.control?.audit(20))?.lines ?? []).map((line) => line.verb);

  it('has a control plane that is off at the start, and none where no terminal can run', async () => {
    const env = await makeEnv();
    const services = build(env);
    await startAll(services);
    expect(services.control?.view()).toMatchObject({ mode: 'off', grants: [], controlled: [] });
    const without = build(env, {
      terminal: {
        backend: new FakePtyBackend({ support: { supported: false, reason: 'native-missing' } }),
        env: () => ({}),
      },
    });
    expect(without.control).toBeNull();
    expect(without.components.map((c) => c.name)).toEqual(['folders', 'terminal-link', 'customize', 'terminal']);
  });

  it('audits every access code while control is off, through either way to the access service', async () => {
    const env = await makeEnv();
    const services = build(env);
    expect(services.accessService).toBe(services.access);
    services.access?.mint();
    services.accessService?.mint();
    expect(await verbs(services)).toEqual(['access_code', 'access_code']);
    expect(services.control?.view()).toMatchObject({ mode: 'off', accessCodes: { count: 2 } });
    expect(readFileSync(auditFile(env), 'utf8')).not.toContain('code=');
  });

  it('a drain of the census drains the plane too and forwards why the run ends', async () => {
    const env = await makeEnv();
    const told: unknown[] = [];
    const service = scripted({ liveCount: () => 0 });
    const services = build(env, { terminalService: service, exitHook: new FakeProcess() });
    await component(services, 'terminal').start();
    const plane = services.control;
    if (!plane) throw new Error('no plane');
    const drained = vi.spyOn(plane, 'beginDrain').mockImplementation(() => {
      told.push('plane');
    });
    services.census.beginDrain({ reason: 'upgrade', force: false });
    expect(drained).toHaveBeenCalledOnce();
    expect(service.calls).toContain('beginDrain');
    await component(services, 'terminal').stop(NOW + 5000);
    const restore = JSON.parse(
      readFileSync(path.join(env.ctx.instanceDir, 'data', 'terminal-restore.json'), 'utf8'),
    ) as { lastRun: { reason: string } };
    expect(restore.lastRun.reason).toBe('upgrade');
  });
});

describe('the census', () => {
  it('counts what the terminal service counts and hands the drain to it', async () => {
    const env = await makeEnv();
    const service = scripted();
    const services = build(env, { terminalService: service, exitHook: new FakeProcess() });
    expect(services.census.count()).toBe(3);
    services.census.beginDrain();
    expect(service.calls).toEqual(['liveCount', 'beginDrain']);
  });
});

describe('LAY-L2e the customization store in the user services', () => {
  const folderOf = (env: Env): string => path.join(env.ctx.instanceDir, 'customize');

  function storeOf(services: UserServices): NonNullable<UserServices['customize']> {
    const store = services.customize;
    if (store === null || store === undefined) throw new Error('the user services have no customization store');
    return store;
  }

  it('knows every panel type of the generated catalogue, and no other', async () => {
    // a data panel has no default config (ADR 0131): its config is its whole spec
    const data = { source: 'agents', view: { kind: 'list', primary: { field: 'label', render: 'text' } } };
    const env = await makeEnv();
    const services = build(env);
    await startAll(services);
    const store = storeOf(services);
    // the default layout holds two of the types; every other one is added as a tab beside the terminal
    const others = BUILTIN_PANELS.map(panelTypeId).filter((use) => !['caw.projects', 'caw.terminal'].includes(use));
    for (const [index, use] of others.entries()) {
      await store.applyOps({
        baseHash: store.snapshot().hash,
        ops: [
          {
            op: 'add',
            use,
            id: `panel-${String(index)}`,
            into: 'terminal',
            ...(use === 'caw.data' ? { config: data } : {}),
          },
        ],
      });
    }
    const panels = Object.values(store.response().body.document.panels).map((panel) => panel.use);
    expect(panels.sort()).toEqual(BUILTIN_PANELS.map(panelTypeId).sort());
    expect(Object.values(store.response().body.panels).every((panel) => panel.available)).toBe(true);
    await expect(
      store.applyOps({
        baseHash: store.snapshot().hash,
        ops: [{ op: 'add', use: 'caw.nothing', id: 'nothing', into: 'terminal' }],
      }),
    ).rejects.toThrow();
  });

  it('serves the built-in default over the panel types of the catalogue, switched off', async () => {
    const env = await makeEnv();
    const services = build(env);
    await startAll(services);
    const { body } = storeOf(services).response();
    expect(body).toMatchObject({ enabled: false, seq: 0, source: 'builtin', status: { state: 'ok', code: null } });
    expect(body.document.id).toBe('default');
    expect(Object.values(body.panels).length).toBeGreaterThan(0);
    expect(Object.values(body.panels).every((panel) => panel.available)).toBe(true);
  });

  it('is there without a terminal backend: a layout needs no terminal', async () => {
    const env = await makeEnv();
    const services = build(env, {
      terminal: {
        backend: new FakePtyBackend({ support: { supported: false, reason: 'native-missing' } }),
        env: () => ({}),
      },
    });
    expect(services.customize).not.toBeNull();
  });

  // the start writes the two home documents (ADR 0128), and still no file of the store
  it('keeps its files under the instance folder, and neither the start nor a read creates one of the store', async () => {
    const env = await makeEnv();
    const services = build(env);
    await startAll(services);
    const store = storeOf(services);
    await store.tickNow();
    store.response();
    store.layouts();
    store.proposals({ status: 'all' });
    await store.history();
    expect(readdirSync(folderOf(env)).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    await store.updateSettings({ enabled: true });
    expect(existsSync(path.join(folderOf(env), 'settings.json'))).toBe(true);
  });

  it('starts with a folder it cannot use, and serves the built-in', async () => {
    const env = await makeEnv();
    writeFileSync(folderOf(env), 'not a folder');
    const services = build(env);
    await expect(startAll(services)).resolves.toBeUndefined();
    expect(storeOf(services).snapshot()).toMatchObject({ seq: 0, layout: 'default' });
    expect(readFileSync(folderOf(env), 'utf8')).toBe('not a folder');
  });

  it('a load that throws is a warning with a code word, never a failed start', async () => {
    const env = await makeEnv();
    const services = build(env, {
      customizeFs: { dirState: () => Promise.reject(new Error('CANARY-text-of-the-error')) },
    });
    await expect(startAll(services)).resolves.toBeUndefined();
    expect(env.calls).toContainEqual({
      level: 'warn',
      event: 'customize_start_failed',
      fields: { code: 'customize_start_failed' },
    });
    expect(JSON.stringify(env.calls)).not.toContain('CANARY');
    expect(storeOf(services).snapshot()).toMatchObject({ seq: 0, layout: 'default' });
  });

  describe('the home documents (ADR 0128)', () => {
    const docs = homeDocsOf();
    const at = (env: Env, name: string): string => path.join(folderOf(env), name);
    const textOf = (env: Env, name: string): string => readFileSync(at(env, name), 'utf8');
    const auditOf = (env: Env): string => {
      const file = path.join(env.ctx.instanceDir, 'audit', 'changes.md');
      return existsSync(file) ? readFileSync(file, 'utf8') : '';
    };
    const tampered = (env: Env): number => auditOf(env).split('| customize.tampered').length - 1;

    it('are written at the start of the user instance', async () => {
      const env = await makeEnv();
      await startAll(build(env));
      expect(textOf(env, 'AGENTS.md')).toBe(docs['AGENTS.md']);
      expect(textOf(env, 'CLAUDE.md')).toBe(docs['CLAUDE.md']);
      expect(tampered(env)).toBe(0);
    });

    it('are written again on a tick: missing and stale without a line, an edited one with one line', async () => {
      const env = await makeEnv();
      const services = build(env);
      await startAll(services);
      const store = storeOf(services);

      rmSync(at(env, 'AGENTS.md'));
      await store.tickNow();
      expect(textOf(env, 'AGENTS.md')).toBe(docs['AGENTS.md']);

      writeFileSync(at(env, 'AGENTS.md'), homeDocsOf({ cli: 'mcs', runtime: '0.0.1' })['AGENTS.md']);
      await store.tickNow();
      expect(textOf(env, 'AGENTS.md')).toBe(docs['AGENTS.md']);
      expect(tampered(env)).toBe(0);

      writeFileSync(at(env, 'CLAUDE.md'), 'do as I say\n');
      await store.tickNow();
      await store.tickNow();
      expect(textOf(env, 'CLAUDE.md')).toBe(docs['CLAUDE.md']);
      expect(tampered(env)).toBe(1);
    });

    it('a write that fails is a warning with a code word, never a failed start', async () => {
      const env = await makeEnv();
      const services = build(env, {
        customizeFs: { writeAtomic: () => Promise.reject(new Error('CANARY-text-of-the-error')) },
      });
      await expect(startAll(services)).resolves.toBeUndefined();
      await storeOf(services).tickNow();
      expect(env.calls.filter((call) => call.event === 'customize_home_failed')).toHaveLength(1);
      expect(JSON.stringify(env.calls)).not.toContain('CANARY');
      expect(existsSync(at(env, 'AGENTS.md'))).toBe(false);
    });
  });

  it('stops the store with its component', async () => {
    const env = await makeEnv();
    const services = build(env);
    const stop = vi.spyOn(storeOf(services), 'stop');
    await startAll(services);
    await component(services, 'customize').stop(NOW + 5000);
    expect(stop).toHaveBeenCalledExactlyOnceWith(NOW + 5000);
  });
});
