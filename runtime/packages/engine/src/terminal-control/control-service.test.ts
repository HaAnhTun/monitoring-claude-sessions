// The control plane over fake ports (design 5.12, ADR 0116 to 0118): every pipeline of an agent and of a person over real
// `Session` objects on a scripted pseudo terminal, a hand-filled monitor and settings files that are a map. What matters most
// is what is NOT written to the terminal. Time is faked: the injected clock and the global timers move together.
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ControlPromptResponseSchema,
  ControlSessionsResponseSchema,
  ControlSpawnResponseSchema,
  ControlViewSchema,
  ControlWhoamiResponseSchema,
  type ControlCreateGrantBody,
  type TerminalLink,
} from '@mcs/shared';
import { CANARY, FIXTURE_EPOCH_MS, FakeClock, useTempDirs } from '@mcs/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TerminalError } from '../terminal/errors.ts';
import { FakePty } from '../terminal/fake-pty.ts';
import { createControlPlane, type ControlAgent, type ControlPlane, type ControlPlaneDeps } from './control-service.ts';
import { VERIFIED_PROMPT_PROFILE, type PromptProfile } from './prompt-profile.ts';
import { FakeMonitor, FakeTerminals, type FakeEntry } from './testing.ts';

const makeTemp = useTempDirs();
const ESC = '\u001b';
const PASTED = (text: string): string => `${ESC}[200~${text}${ESC}[201~`;
const FOLDER = 'D:\\work\\app';
const KEY = 'd--work-app';
const OTHER_FOLDER = 'D:\\work\\blog';
const OTHER_KEY = 'd--work-blog';
const ALL_VERBS = ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'] as const;
const BUDGETS = { maxChildren: 3, maxLive: 3, maxPrompts: 20, promptsPerMinute: 12 };
const ASKING = '{"permissions":{"defaultMode":"manual"}}';

interface Options {
  readonly args?: readonly string[];
  readonly maxSessions?: number;
  readonly profile?: PromptProfile;
  /** False: a new session stays unlinked, as while a startup question is open. */
  readonly autoLink?: boolean;
  /** False: the registry stays `idle` after a CR, so no turn is ever seen to start. */
  readonly turnStarts?: boolean;
}

/** What the fake world knows about one terminal. */
interface World {
  /** The registry word; null reads "follow the keys". */
  word: 'busy' | 'idle' | 'waiting' | null | undefined;
  /** How many CRs the registry has seen the end of the turn of. */
  turnsDone: number;
}

function sessionId(name: string): string {
  const digit = /(\d+)$/.exec(name)?.[1] ?? '0';
  return `${digit.padStart(8, '0')}-1111-4111-8111-111111111111`;
}

const planes: ControlPlane[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(async () => {
  for (const plane of planes.splice(0)) await plane.stop();
  vi.useRealTimers();
});

function rig(o: Options = {}) {
  const dir = makeTemp('control-service').path;
  const claudeHome = path.join(dir, 'claude-home');
  const userSettings = path.join(claudeHome, 'settings.json');
  const settings = new Map<string, string>([[userSettings, ASKING]]);
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const monitor = new FakeMonitor();
  const terminals = new FakeTerminals({ clock, createPty: (pid) => new FakePty({ pid }) });
  const worlds = new Map<string, World>();
  const world = (name: string): World => {
    let found = worlds.get(name);
    if (found === undefined) {
      found = { word: undefined, turnsDone: 0 };
      worlds.set(name, found);
    }
    return found;
  };
  const written = (name: string): string => terminals.pty(name).writtenText;
  const crs = (name: string): number => written(name).split('\r').length - 1;
  const iso = (offsetMs = 0): string => new Date(clock.now() + offsetMs).toISOString();
  const link = (name: string, patch: Partial<TerminalLink>): void => {
    terminals.links.set(name, patch);
  };
  /** A fresh child at its prompt: linked, idle, no transcript yet. */
  const fresh = (name: string): void => {
    link(name, {
      status: 'linked',
      sessionId: sessionId(name),
      registryStatus: 'idle',
      claudePid: terminals.get(name)?.info().pid ?? null,
      since: iso(-2000),
    });
    terminals.pty(name).emitData(`${ESC}[?2004h`);
  };
  /** The turn of a session is over: the transcript holds it and the registry says idle again. */
  const finishTurn = (name: string, answer = 'done'): void => {
    const entries = monitorEntries.get(name) ?? [];
    entries.push({ t: iso(), k: 'prompt', text: typedText(name) }, { t: iso(), k: 'say', text: answer });
    monitorEntries.set(name, entries);
    monitor.setTranscript(sessionId(name), entries);
    monitor.setSession(sessionId(name), {
      state: { rule: 'S-8c', state: 'turn_ended', since: iso() },
      lastActivityAt: iso(),
    });
    world(name).turnsDone = crs(name);
    link(name, { registryStatus: 'idle' });
  };
  /** The turn goes on or is over, and the transcript got these entries: no prompt of anybody unless one is among them. */
  const recorded = (name: string, ...added: readonly Omit<FakeEntry, 't'>[]): void => {
    const entries = monitorEntries.get(name) ?? [];
    entries.push(...added.map((entry) => ({ t: iso(), ...entry })));
    monitorEntries.set(name, entries);
    monitor.setTranscript(sessionId(name), entries);
    monitor.setSession(sessionId(name), {
      state: { rule: 'S-8c', state: 'turn_ended', since: iso() },
      lastActivityAt: iso(),
    });
  };
  const monitorEntries = new Map<string, FakeEntry[]>();
  /** The text of the last paste. */
  const typedText = (name: string): string => {
    const last = written(name).split(`${ESC}[200~`).at(-1) ?? '';
    return last.split(`${ESC}[201~`)[0] ?? '';
  };

  const deps: ControlPlaneDeps = {
    clock,
    logger: { info: () => undefined },
    instanceDir: dir,
    claudeHome,
    terminals: {
      create: async (folder, options) => {
        const { name } = await terminals.create({ folder, ...options });
        if (o.autoLink ?? true) fresh(name);
        return { name };
      },
      get: (name) => terminals.get(name),
      liveCount: () => terminals.liveCount(),
      kill: (name) => terminals.kill(name),
      onChange: (listener) => terminals.onChange(listener),
    },
    config: { maxSessions: o.maxSessions ?? 8, args: o.args ?? [] },
    linker: terminals.links,
    monitor,
    folders: {
      find: (key) =>
        Promise.resolve(({ [KEY]: FOLDER, [OTHER_KEY]: OTHER_FOLDER } as Record<string, string>)[key] ?? null),
    },
    registryStatus: (name) => {
      const { word, turnsDone } = world(name);
      if (word !== undefined) return Promise.resolve(word);
      return Promise.resolve((o.turnStarts ?? true) && crs(name) > turnsDone ? 'busy' : 'idle');
    },
    profile: o.profile ?? VERIFIED_PROMPT_PROFILE,
    platform: 'win32',
    realpath: (folder) => Promise.resolve(folder),
    readSettings: (file) => Promise.resolve(settings.get(file) ?? null),
  };
  const plane = createControlPlane(deps);
  planes.push(plane);

  /** Runs a call to its end while the fake time passes. */
  async function run<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const settled = work.then(
      (value) => {
        done = true;
        return { ok: true as const, value };
      },
      (error: unknown) => {
        done = true;
        return { ok: false as const, error };
      },
    );
    for (let step = 0; step < 5000; step += 1) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      // read through a function: the compiler does not see that the handlers above change the flag
      if (isDone()) break;
      clock.advance(100);
      await vi.advanceTimersByTimeAsync(100);
    }
    function isDone(): boolean {
      return done;
    }
    const result = await settled;
    if (!result.ok) throw result.error;
    return result.value;
  }
  const advance = async (ms: number): Promise<void> => {
    for (let passed = 0; passed < ms; passed += 100) {
      clock.advance(100);
      await vi.advanceTimersByTimeAsync(100);
    }
  };

  const grantBody = (over: Partial<ControlCreateGrantBody> = {}): ControlCreateGrantBody => ({
    label: 'nightly',
    verbs: [...ALL_VERBS],
    folders: [KEY],
    named: [],
    ttlSeconds: 3600,
    budgets: BUDGETS,
    allowUnpromptedChildren: false,
    ...over,
  });
  /** Turns control on (once) and creates a grant. */
  async function granted(over: Partial<ControlCreateGrantBody> = {}) {
    await run(plane.setMode('on'));
    const { grant, bearer } = await run(plane.createScriptGrant(grantBody(over)));
    const verdict = plane.verify(`Bearer ${bearer}`);
    if (!verdict.ok) throw new Error('the bearer was refused');
    return { grant, bearer, agent: plane.agent(verdict.principal) };
  }
  /** A session a person started, linked and at its prompt. */
  async function personSession(folder = FOLDER): Promise<string> {
    const { name } = await terminals.create({ folder });
    fresh(name);
    return name;
  }
  async function child(agent: ControlAgent): Promise<string> {
    return (await run(agent.spawn({}))).name;
  }
  const audit = async () => (await plane.audit(200)).lines;

  return {
    dir,
    claudeHome,
    userSettings,
    settings,
    clock,
    monitor,
    terminals,
    plane,
    world,
    written,
    link,
    fresh,
    finishTurn,
    recorded,
    iso,
    run,
    advance,
    grantBody,
    granted,
    personSession,
    child,
    audit,
  };
}

const refusal = (code: string, issue?: string): unknown =>
  expect.objectContaining(
    issue === undefined ? { code } : { code, details: [expect.objectContaining({ issue }) as unknown] },
  );

describe('TC-CTL-58 spawn: the budgets', () => {
  it('starts a session in the granted folder, ready for a prompt, and types nothing', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const started = await r.run(agent.spawn({}));
    expect(started).toMatchObject({ folder: 'app', startedReady: true, prompt: null, state: { readiness: 'ready' } });
    expect(r.terminals.created).toEqual([FOLDER]);
    expect(r.written(started.name)).toBe('');
    expect(r.plane.view().controlled).toEqual([
      expect.objectContaining({ name: started.name, role: 'child', lastPromptAt: null }),
    ]);
    expect(r.plane.startedBy(started.name)).toMatchObject({ label: 'nightly' });
    // what the server sends is what the wire contract takes
    expect(ControlSpawnResponseSchema.parse(started)).toEqual(started);
    expect(ControlViewSchema.parse(r.plane.view())).toBeDefined();
  });

  it('counts what it started and gives the count back when the terminal could not be created', async () => {
    const r = rig();
    const { agent } = await r.granted({ budgets: { ...BUDGETS, maxChildren: 1 } });
    const create = vi.spyOn(r.terminals, 'create').mockRejectedValueOnce(new TerminalError('SPAWN_FAILED'));
    await expect(r.run(agent.spawn({}))).rejects.toMatchObject({ code: 'SPAWN_FAILED' });
    create.mockRestore();
    expect(r.plane.view().grants[0]?.used).toMatchObject({ children: 0, live: 0 });
    await r.child(agent);
    await expect(r.run(agent.spawn({}))).rejects.toEqual(refusal('control_budget', 'children'));
    // the refused calls are counted: stop writes their lines, after the one of the call that started a session
    await r.run(r.plane.stop());
    expect((await r.audit()).filter((line) => line.verb === 'spawn').map((line) => [line.outcome, line.count])).toEqual(
      [
        ['ok', 1],
        ['spawn_failed', 1],
        ['control_budget', 1],
      ],
    );
  });

  it('leaves one terminal slot free for a person', async () => {
    const r = rig({ maxSessions: 2 });
    await r.personSession();
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({}))).rejects.toEqual(refusal('control_budget', 'slots'));
    expect(r.terminals.liveCount()).toBe(1);
  });

  it('starts only in a folder of the grant', async () => {
    const r = rig();
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({ folder: OTHER_FOLDER }))).rejects.toEqual(refusal('grant_scope'));
    await expect(r.run(agent.spawn({ folder: 'D:\\work\\app2' }))).rejects.toEqual(refusal('grant_scope'));
    await expect(r.run(agent.spawn({ folder: 'D:\\work\\app\\sub' }))).resolves.toMatchObject({ folder: 'sub' });
    expect(r.terminals.created).toEqual(['D:\\work\\app\\sub']);
  });
});

describe('TC-AUDSEC-43 a child is held to the settings it started with (AUDSEC-F13)', () => {
  it('starts a held session, and one that is not held for a grant with the tick', async () => {
    const r = rig();
    const { agent } = await r.granted();
    await r.run(agent.spawn({}));
    const ticked = await r.granted({ allowUnpromptedChildren: true });
    await r.run(ticked.agent.spawn({}));
    expect(r.terminals.requests.map((request) => request.holdSettings)).toEqual([true, false]);
  });
});

describe('TC-AUDSEC-44 a child that cannot be held is not started (AUDSEC-F13)', () => {
  const OFF = '{"permissions":{"defaultMode":"manual"},"disableAllHooks":true}';
  const hooksDisabled = (...causes: readonly (readonly [path: string, issue: string])[]): unknown =>
    expect.objectContaining({
      code: 'spawn_launch_unsafe',
      details: causes.map(([at, issue]) => ({ path: at, issue })),
    });

  // The third column: whether the dialog offers the tick. It judges the flags and the user file, not the files of a folder.
  it.each<[string, string, (claudeHome: string) => string, boolean]>([
    ['the user file', 'settings.user', (claudeHome) => path.join(claudeHome, 'settings.json'), true],
    ['the project file', 'settings.project', () => path.join(FOLDER, '.claude', 'settings.json'), false],
    ['the local file', 'settings.local', () => path.join(FOLDER, '.claude', 'settings.local.json'), false],
  ])(
    'refuses the spawn when %s turns hooks off, names it, and the tick takes it',
    async (_what, scope, fileOf, offered) => {
      const r = rig();
      r.settings.set(fileOf(r.claudeHome), OFF);
      const { agent } = await r.granted();
      expect(r.plane.view().launchUnprompted).toBe(offered);
      await expect(r.run(agent.spawn({}))).rejects.toEqual(hooksDisabled([scope, 'hooks_disabled']));
      expect(r.terminals.created).toEqual([]);
      expect(r.plane.view().grants[0]?.used).toMatchObject({ children: 0, live: 0 });

      const ticked = await r.granted({ allowUnpromptedChildren: true });
      await expect(r.run(ticked.agent.spawn({}))).resolves.toMatchObject({ startedReady: true });
    },
  );

  it.each([
    ['--safe-mode', 'safe_mode_flag'],
    ['--bare', 'bare_flag'],
    ['--bare=true', 'bare_flag'],
  ])('refuses the spawn under the launch flag %s and names it (%s)', async (flag, issue) => {
    const r = rig({ args: [flag] });
    const { agent } = await r.granted();
    expect(r.plane.view().launchUnprompted).toBe(true);
    await expect(r.run(agent.whoami())).resolves.toMatchObject({ launchUnprompted: true });
    await expect(r.run(agent.spawn({}))).rejects.toEqual(hooksDisabled(['terminal.args', issue]));
    expect(r.terminals.created).toEqual([]);
  });

  it('names every cause of hooks off at once: each flag once, and each file', async () => {
    const r = rig({ args: ['--bare', '--safe-mode', '--bare'] });
    r.settings.set(path.join(r.claudeHome, 'settings.json'), OFF);
    r.settings.set(path.join(FOLDER, '.claude', 'settings.local.json'), OFF);
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({}))).rejects.toEqual(
      hooksDisabled(
        ['terminal.args', 'bare_flag'],
        ['terminal.args', 'safe_mode_flag'],
        ['settings.user', 'hooks_disabled'],
        ['settings.local', 'hooks_disabled'],
      ),
    );
    expect(r.terminals.created).toEqual([]);
  });

  it('still types into a session of a person, which is not held either way', async () => {
    const r = rig();
    r.settings.set(path.join(FOLDER, '.claude', 'settings.json'), OFF);
    const own = await r.personSession();
    const { agent } = await r.granted({ folders: [], named: [own] });
    await expect(r.run(agent.prompt(own, { text: 'FIXTURE' }))).resolves.toMatchObject({ duplicate: false });
  });
});

describe('TC-CTL-59 launch safety from the flags and from the settings files', () => {
  it('a launch flag that skips the questions needs the tick of the person', async () => {
    const r = rig({ args: ['--dangerously-skip-permissions'] });
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({}))).rejects.toEqual(refusal('spawn_launch_unsafe'));
    expect(r.terminals.created).toEqual([]);
    expect(r.plane.view()).toMatchObject({ launchUnprompted: true, grants: [{ used: { children: 0, live: 0 } }] });

    const ticked = await r.granted({ allowUnpromptedChildren: true });
    await expect(r.run(ticked.agent.spawn({}))).resolves.toMatchObject({ startedReady: true });
  });

  it('a settings file of the folder refuses the start, and written after the start it refuses the next prompt', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const project = path.join(FOLDER, '.claude', 'settings.local.json');
    r.settings.set(project, '{"permissions":{"defaultMode":"acceptEdits"}}');
    await expect(r.run(agent.spawn({}))).rejects.toEqual(refusal('spawn_launch_unsafe'));

    r.settings.delete(project);
    const name = await r.child(agent);
    r.settings.set(project, '{"permissions":{"defaultMode":"bypassPermissions"}}');
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('spawn_launch_unsafe'));
    expect(r.written(name)).toBe('');

    r.settings.set(project, 'not json');
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('spawn_launch_unsafe'));
  });

  it('with no mode set anywhere the client starts without asking, so the tick is needed; a flag that asks is enough', async () => {
    const r = rig();
    r.settings.clear();
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({}))).rejects.toEqual(refusal('spawn_launch_unsafe'));
    await expect(r.run(agent.whoami())).resolves.toMatchObject({ launchUnprompted: true });

    const asking = rig({ args: ['--permission-mode', 'manual'] });
    asking.settings.clear();
    const second = await asking.granted();
    await expect(asking.run(second.agent.spawn({}))).resolves.toMatchObject({ startedReady: true });
    await expect(asking.run(second.agent.whoami())).resolves.toMatchObject({ launchUnprompted: false });
  });

  it.each([
    ['project', 'settings.json', '{"permissions":{"defaultMode":"bypassPermissions"}}', 'permissive_mode'],
    ['local', 'settings.local.json', '{"permissions":{"defaultMode":"acceptEdits"}}', 'permissive_mode'],
    ['local', 'settings.local.json', 'not json', 'invalid'],
  ])('only the %s file of the folder refuses: the refusal names it (%s, %s)', async (scope, file, text, issue) => {
    const r = rig();
    const { agent } = await r.granted();
    r.settings.set(path.join(FOLDER, '.claude', file), text);
    await expect(r.run(agent.spawn({}))).rejects.toMatchObject({
      code: 'spawn_launch_unsafe',
      details: [{ path: `settings.${scope}`, issue }],
    });
    // The dialog offers its tick by this word, which the files of a folder do not change.
    expect(r.plane.view()).toMatchObject({ launchUnprompted: false });
    expect(r.terminals.created).toEqual([]);
  });

  it('names the same file when it refuses a prompt, and types nothing', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.settings.set(path.join(FOLDER, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"auto"}}');
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toMatchObject({
      code: 'spawn_launch_unsafe',
      details: [{ path: 'settings.project', issue: 'permissive_mode' }],
    });
    expect(r.written(name)).toBe('');
  });

  it('names every cause at once: the flag and each file', async () => {
    const r = rig({ args: ['--dangerously-skip-permissions'] });
    r.settings.clear();
    r.settings.set(path.join(FOLDER, '.claude', 'settings.local.json'), '[]');
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({}))).rejects.toMatchObject({
      details: [
        { path: 'terminal.args', issue: 'permissive_flag' },
        { path: 'settings.local', issue: 'invalid' },
      ],
    });
  });

  it('says that no file names a mode', async () => {
    const r = rig();
    r.settings.clear();
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({}))).rejects.toMatchObject({
      code: 'spawn_launch_unsafe',
      details: [{ path: 'settings', issue: 'no_mode' }],
    });
  });
});

describe('TC-CTL-60 spawn: the ready wait and the first prompt', () => {
  it('types the prompt once the child is ready', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const started = await r.run(agent.spawn({ prompt: 'first task' }));
    expect(started).toMatchObject({ startedReady: true, prompt: { token: expect.stringMatching(/^pt_1_/) as string } });
    expect(r.written(started.name)).toBe(`${PASTED('first task')}\r`);
    expect((await r.audit()).map((line) => line.verb)).toEqual(expect.arrayContaining(['spawn', 'prompt']));
  });

  it('keeps a session that is not ready in time alive and types nothing into it', async () => {
    const r = rig({ autoLink: false });
    const { agent } = await r.granted();
    const started = await r.run(agent.spawn({ prompt: 'first task' }));
    expect(started).toMatchObject({ startedReady: false, prompt: null, state: { readiness: 'not_observable' } });
    expect(r.written(started.name)).toBe('');
    expect(r.terminals.get(started.name)).toBeDefined();
  });

  it('a first prompt that is refused with nothing typed still answers the name of the session', async () => {
    const r = rig();
    const { agent } = await r.granted();
    // the first terminal of the rig: its registry shows a dialog at the moment of typing
    r.world('app-1').word = 'waiting';
    const started = await r.run(agent.spawn({ prompt: 'first task' }));
    expect(started).toMatchObject({ name: 'app-1', startedReady: true, prompt: null });
    expect(ControlSpawnResponseSchema.parse(started)).toEqual(started);
    expect(r.written('app-1')).toBe('');
    // the refused prompt is counted: stop writes its line
    await r.run(r.plane.stop());
    expect((await r.audit()).filter((line) => line.verb !== 'grant_create' && line.verb !== 'mode')).toEqual([
      expect.objectContaining({ verb: 'spawn', outcome: 'ok', session: 'app-1' }),
      expect.objectContaining({ verb: 'prompt', outcome: 'session_blocked', session: 'app-1' }),
    ]);
  });

  it('a first prompt that stalled names the session it started in its error', async () => {
    const r = rig({ turnStarts: false });
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({ prompt: 'first task' }))).rejects.toMatchObject({
      code: 'prompt_stalled',
      details: [
        { path: 'text', issue: 'no_turn' },
        { path: 'session', issue: 'app-1' },
      ],
    });
    expect(r.terminals.get('app-1')).toBeDefined();
    expect((await r.run(agent.ls())).sessions.map((session) => session.name)).toEqual(['app-1']);
  });

  it('refuses before anything is created: no prompt verb, a text that may not be typed, an unverified profile', async () => {
    const r = rig();
    const spawnOnly = await r.granted({ verbs: ['spawn'] });
    await expect(r.run(spawnOnly.agent.spawn({ prompt: 'x' }))).rejects.toEqual(refusal('grant_scope'));
    const { agent } = await r.granted();
    for (const text of ['!echo FIXTURE', '  /clear', 'ends in a backslash\\']) {
      await expect(r.run(agent.spawn({ prompt: text })), JSON.stringify(text)).rejects.toEqual(
        refusal('prompt_invalid'),
      );
    }
    const none = await r.granted({ budgets: { ...BUDGETS, maxPrompts: 0 } });
    await expect(r.run(none.agent.spawn({ prompt: 'x' }))).rejects.toEqual(refusal('control_budget', 'prompts'));
    expect(r.terminals.created).toEqual([]);

    const unverified = rig({ profile: { ...VERIFIED_PROMPT_PROFILE, verifiedAt: null } });
    const other = await unverified.granted();
    await expect(unverified.run(other.agent.spawn({ prompt: 'x' }))).rejects.toEqual(refusal('prompt_unverified'));
    expect(unverified.terminals.created).toEqual([]);
    await expect(unverified.run(other.agent.whoami())).resolves.toMatchObject({ promptsEnabled: false });
  });
});

describe('TC-CTL-61 prompt: the refusals type nothing', () => {
  it('a text that starts a mode of the input box, also behind blanks (spike B)', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    for (const text of ['!echo FIXTURE', '  \n !echo FIXTURE', '/clear', ' /exit', '# x', '& x']) {
      await expect(r.run(agent.prompt(name, { text })), JSON.stringify(text)).rejects.toEqual(
        refusal('prompt_invalid', 'leading_mode'),
      );
    }
    expect(r.written(name)).toBe('');
    expect(r.plane.view().grants[0]?.used.prompts).toBe(0);
  });

  it('a session that is not observed as ready', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const attempt = () => r.run(agent.prompt(name, { text: 'hello' }));

    r.link(name, { registryStatus: 'busy' });
    await expect(attempt()).rejects.toEqual(refusal('session_busy'));
    r.link(name, { registryStatus: 'waiting', waitingFor: 'permission prompt' });
    await expect(attempt()).rejects.toEqual(refusal('session_blocked'));
    r.link(name, { registryStatus: null, waitingFor: null });
    await expect(attempt()).rejects.toEqual(refusal('not_observable'));
    r.link(name, { status: 'pending', registryStatus: 'idle' });
    await expect(attempt()).rejects.toEqual(refusal('not_observable'));
    expect(r.written(name)).toBe('');
  });

  it('a registry that no longer says idle at the moment of typing', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.world(name).word = 'waiting';
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('session_blocked'));
    r.world(name).word = null;
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('not_observable'));
    expect(r.written(name)).toBe('');
    expect(r.plane.view().grants[0]?.used.prompts).toBe(0);
  });

  it('a session out of scope is answered like one that does not exist; an ended one too', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const person = await r.personSession();
    const outOfScope = r.run(agent.prompt(person, { text: 'hello' }));
    await expect(outOfScope).rejects.toEqual(refusal('terminal_not_found'));
    await expect(r.run(agent.prompt('no-such-9', { text: 'hello' }))).rejects.toEqual(refusal('terminal_not_found'));
    const name = await r.child(agent);
    await r.run(r.terminals.kill(name));
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('terminal_not_found'));
    expect(r.written(person)).toBe('');
  });
});

describe('TC-CTL-62 prompt: what is typed, the token, the idempotency key and the audit', () => {
  it('pastes the text, sends one CR, records the turn and audits size and fingerprint only', async () => {
    const r = rig();
    const { agent, bearer } = await r.granted();
    const name = await r.child(agent);
    const text = `line one ${CANARY.controlPrompt}\nline two`;
    const answer = await r.run(agent.prompt(name, { text, key: 'job-1' }));
    expect(answer).toMatchObject({ duplicate: false, token: expect.stringMatching(/^pt_1_[0-9a-f]{12}$/) as string });
    expect(r.written(name)).toBe(`${PASTED(text)}\r`);
    expect(r.plane.view().controlled[0]?.lastPromptAt).not.toBeNull();

    expect(ControlPromptResponseSchema.parse(answer)).toEqual(answer);
    const again = await r.run(agent.prompt(name, { text, key: 'job-1' }));
    expect(again).toEqual({ ...answer, duplicate: true });
    expect(r.written(name)).toBe(`${PASTED(text)}\r`);
    expect(r.plane.view().grants[0]?.used.prompts).toBe(1);

    const lines = (await r.audit()).filter((line) => line.verb === 'prompt');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      outcome: 'ok',
      session: name,
      bytes: Buffer.byteLength(text, 'utf8'),
      fp: answer.token.slice(-12),
    });
    const file = readFileSync(path.join(r.dir, 'audit', 'control.jsonl'), 'utf8');
    for (const secret of [CANARY.controlPrompt, bearer, 'line two', 'D:']) expect(file).not.toContain(secret);
  });
});

describe('TC-CTL-63 a person has the right of way', () => {
  it('nothing is typed within 8 seconds of a person typing', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.terminals.get(name)?.write('x');
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('human_active'));
    expect(r.written(name)).toBe('x');
  });

  it('nothing is appended to what a person typed and did not send, until the conversation moved on', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    await r.run(agent.prompt(name, { text: 'first' }));
    await r.advance(1000);
    r.finishTurn(name);
    await r.advance(2000);
    r.terminals.get(name)?.write('!');
    await r.advance(20_000);
    const before = r.written(name);
    await expect(r.run(agent.prompt(name, { text: 'second' }))).rejects.toEqual(
      refusal('human_active', 'unsent_input'),
    );
    expect(r.written(name)).toBe(before);
    // the person sends it: the transcript moves on past the keys
    r.finishTurn(name);
    await r.advance(2000);
    await expect(r.run(agent.prompt(name, { text: 'second' }))).resolves.toMatchObject({ duplicate: false });
  });

  it('a report that the terminal of a viewer sends by itself is not a key of a person', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    // a window that opens the session while the first prompt is typed
    const pty = r.terminals.pty(name);
    const write = pty.write.bind(pty);
    vi.spyOn(pty, 'write').mockImplementationOnce((data) => {
      write(data);
      r.terminals.get(name)?.write(`${ESC}[O`);
    });
    await r.run(agent.prompt(name, { text: 'first' }));
    r.finishTurn(name);
    await r.advance(2000);
    r.terminals.get(name)?.write(`${ESC}[I`);
    await expect(r.run(agent.prompt(name, { text: 'second' }))).resolves.toMatchObject({ duplicate: false });
  });

  it('a submitted prompt empties the box, also when the end of the transcript no longer holds it', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    await r.advance(1000);
    // the person types and sends it
    r.terminals.get(name)?.write('y');
    await r.advance(1000);
    r.recorded(name, { k: 'prompt', text: 'y' });
    await r.advance(10_000);
    await r.run(agent.prompt(name, { text: 'first' }));
    // a long turn: what is read of the transcript starts after the prompt
    r.recorded(name, { k: 'say', text: 'done' });
    r.monitor.setTranscript(sessionId(name), [{ t: r.iso(), k: 'say', text: 'done' }], { from: 500 });
    r.world(name).turnsDone = 1;
    await r.advance(10_000);
    await expect(r.run(agent.prompt(name, { text: 'second' }))).resolves.toMatchObject({ duplicate: false });
  });

  it('keys typed while a turn runs stay unsent, whatever the turn and others record after them', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    await r.run(agent.prompt(name, { text: 'first' }));
    r.recorded(name, { k: 'prompt', text: 'first' });
    await r.advance(1000);
    r.terminals.get(name)?.write('!');
    await r.advance(1000);
    r.recorded(name, { k: 'tool', name: 'Bash' }, { k: 'result', text: 'ok' }, { k: 'say', text: 'done' });
    // none of these was sent from the input box
    r.recorded(
      name,
      { k: 'prompt', text: '<task-notification>FIXTURE</task-notification>', relayed: true },
      { k: 'prompt', text: '[Request interrupted by user]' },
      { k: 'prompt', text: 'FIXTURE skill text', injected: true },
      { k: 'prompt', text: '<bash-stdout>FIXTURE</bash-stdout>' },
      { k: 'prompt', text: '<local-command-stdout>FIXTURE</local-command-stdout>' },
      { k: 'say', text: 'noted' },
    );
    r.world(name).turnsDone = 1;
    await r.advance(20_000);
    const before = r.written(name);
    await expect(r.run(agent.prompt(name, { text: 'second' }))).rejects.toEqual(
      refusal('human_active', 'unsent_input'),
    );
    expect(r.written(name)).toBe(before);
  });

  it('keys that waited behind the input lease stand in the box although the record of the prompt is newer', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const pty = r.terminals.pty(name);
    const write = pty.write.bind(pty);
    vi.spyOn(pty, 'write').mockImplementationOnce((data) => {
      write(data);
      r.terminals.get(name)?.write('!');
    });
    await r.run(agent.prompt(name, { text: 'first' }));
    expect(r.written(name)).toBe(`${PASTED('first')}\r!`);
    r.finishTurn(name);
    await r.advance(20_000);
    await expect(r.run(agent.prompt(name, { text: 'second' }))).rejects.toEqual(
      refusal('human_active', 'unsent_input'),
    );
    // the person sends it
    r.recorded(name, { k: 'prompt', text: '!' });
    await r.advance(2000);
    await expect(r.run(agent.prompt(name, { text: 'second' }))).resolves.toMatchObject({ duplicate: false });
  });

  it('counts keys of a fresh session, but not those from before it had a prompt at all', async () => {
    const r = rig({ autoLink: false });
    const { agent } = await r.granted();
    const name = await r.child(agent);
    // the answer to a startup question, before the session is linked
    r.terminals.get(name)?.write('\r');
    r.world(name).turnsDone = 1;
    await r.advance(10_000);
    r.fresh(name);
    await r.advance(10_000);
    r.terminals.get(name)?.write('y');
    await r.advance(10_000);
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('human_active'));
    r.link(name, { since: r.iso() });
    await r.advance(2000);
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).resolves.toMatchObject({ duplicate: false });
    expect(r.written(name)).toBe(`\ry${PASTED('hello')}\r`);
  });

  it('a second prompt for a terminal waits for no one, and a held input lease refuses; both give the budget back', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const lease = r.terminals.get(name)?.beginControlWrite();
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('session_busy'));
    expect(r.plane.view().grants[0]?.used.prompts).toBe(0);
    lease?.end();

    const first = agent.prompt(name, { text: 'one' });
    const second = agent.prompt(name, { text: 'two' });
    const results = await r.run(Promise.allSettled([first, second]));
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(r.written(name).split('\r')).toHaveLength(2);
    expect(r.plane.view().grants[0]?.used.prompts).toBe(1);
  });
});

describe('TC-CTL-64 a stalled prompt and the budgets', () => {
  it('no sign of a turn is prompt_stalled: it stays counted, and the same key types nothing again', async () => {
    const r = rig({ turnStarts: false });
    const { agent } = await r.granted();
    const name = await r.child(agent);
    await expect(r.run(agent.prompt(name, { text: 'hello', key: 'k1' }))).rejects.toEqual(
      refusal('prompt_stalled', 'no_turn'),
    );
    const typed = r.written(name);
    expect(typed).toBe(`${PASTED('hello')}\r`);
    expect(r.plane.view().grants[0]?.used.prompts).toBe(1);
    await expect(r.run(agent.prompt(name, { text: 'hello', key: 'k1' }))).rejects.toEqual(
      refusal('prompt_stalled', 'no_turn'),
    );
    // without the key it is refused too: the text may still stand in the input box
    await r.advance(10_000);
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('human_active'));
    expect(r.written(name)).toBe(typed);
  });

  it('text left in the box by a turn that started before the CR is not pasted over', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const pty = r.terminals.pty(name);
    const write = pty.write.bind(pty);
    vi.spyOn(pty, 'write').mockImplementationOnce((data) => {
      write(data);
      r.world(name).word = 'busy';
    });
    await expect(r.run(agent.prompt(name, { text: 'one' }))).rejects.toEqual(
      refusal('prompt_stalled', 'not_idle_before_submit'),
    );
    await r.advance(1000);
    r.recorded(
      name,
      { k: 'prompt', text: '<task-notification>FIXTURE</task-notification>', relayed: true },
      { k: 'tool', name: 'Bash' },
      { k: 'say', text: 'the background task ended' },
    );
    r.world(name).word = undefined;
    await r.advance(10_000);
    await expect(r.run(agent.prompt(name, { text: 'two' }))).rejects.toEqual(refusal('human_active', 'unsent_input'));
    expect(r.written(name)).toBe(PASTED('one'));
  });

  it('Pause between the text and the CR keeps the CR from being sent', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const pty = r.terminals.pty(name);
    const write = pty.write.bind(pty);
    vi.spyOn(pty, 'write').mockImplementation((data) => {
      write(data);
      r.plane.pause();
    });
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('prompt_stalled'));
    expect(r.written(name)).toBe(PASTED('hello'));
  });

  it('refuses over the prompt budget and gives a slot back when nothing was typed', async () => {
    const r = rig();
    const { agent } = await r.granted({ budgets: { ...BUDGETS, maxPrompts: 1 } });
    const name = await r.child(agent);
    r.world(name).word = 'busy';
    await expect(r.run(agent.prompt(name, { text: 'one' }))).rejects.toEqual(refusal('session_busy'));
    r.world(name).word = undefined;
    await r.run(agent.prompt(name, { text: 'one' }));
    r.finishTurn(name);
    await r.advance(2000);
    await expect(r.run(agent.prompt(name, { text: 'two' }))).rejects.toEqual(refusal('control_budget', 'prompts'));
  });
});

describe('TC-CTL-65 whoami, ls, wait and result', () => {
  it('shows the grant and only the sessions of its scope', async () => {
    const r = rig();
    const person = await r.personSession(OTHER_FOLDER);
    await r.personSession();
    const { agent, grant, bearer } = await r.granted({ named: [person] });
    const name = await r.child(agent);
    const whoami = await r.run(agent.whoami());
    expect(whoami).toMatchObject({ mode: 'on', grant: { id: grant.id, label: 'nightly' }, promptsEnabled: true });
    expect(JSON.stringify(whoami)).not.toContain(bearer);
    const { sessions } = await r.run(agent.ls());
    expect(sessions.map((s) => [s.name, s.role, s.folder])).toEqual(
      expect.arrayContaining([
        [name, 'child', 'app'],
        [person, 'named', 'blog'],
      ]),
    );
    expect(sessions).toHaveLength(2);
    expect(ControlWhoamiResponseSchema.parse(whoami)).toEqual(whoami);
    expect(ControlSessionsResponseSchema.parse({ sessions }).sessions).toHaveLength(2);
    expect(JSON.stringify(sessions)).not.toContain('D:');
  });

  it('waits for the turn of a prompt and reads its answer from the transcript', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const { token } = await r.run(agent.prompt(name, { text: 'what is it' }));
    const waiting = agent.wait(name, { after: token, timeoutMs: 120_000 }, new AbortController().signal);
    await r.advance(3000);
    r.finishTurn(name, 'the answer');
    await expect(r.run(waiting)).resolves.toMatchObject({ outcome: 'ready', turn: token });
    await expect(r.run(agent.result(name, { turn: 'last' }, new AbortController().signal))).resolves.toMatchObject({
      trust: 'untrusted-transcript-text',
      turn: token,
      text: 'the answer',
      complete: true,
      matched: 'fingerprint',
    });
    await expect(
      r.run(agent.result(name, { turn: 'pt_9_000000000000' }, new AbortController().signal)),
    ).rejects.toEqual(refusal('not_observable', 'unknown_turn'));
    expect((await r.run(agent.ls())).sessions[0]?.lastPrompt).toMatchObject({ token });
  });

  it('allows four waits per grant and frees one when its caller goes away', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const gone = new AbortController();
    r.link(name, { registryStatus: 'busy' });
    const waits = [0, 1, 2, 3].map(() => agent.wait(name, { timeoutMs: 200_000 }, gone.signal));
    const ended = Promise.allSettled(waits);
    await r.advance(100);
    await expect(r.run(agent.wait(name, { timeoutMs: 1000 }, gone.signal))).rejects.toEqual(
      refusal('control_budget', 'waits'),
    );
    gone.abort(new Error('client closed'));
    expect((await r.run(ended)).map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
    ]);
    await expect(r.run(agent.wait(name, { timeoutMs: 1000 }, new AbortController().signal))).resolves.toMatchObject({
      outcome: 'timeout',
    });
  });
});

describe('TC-CTL-66 interrupt: one ESC, only into a running turn', () => {
  const escs = (text: string): number => text.split(ESC).length - 1;

  it('sends nothing to an idle session, at a dialog, without a registry or over a typing person', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    await expect(r.run(agent.interrupt(name))).resolves.toEqual({ name, sent: false, reason: 'idle' });
    r.link(name, { registryStatus: 'waiting' });
    await expect(r.run(agent.interrupt(name))).rejects.toEqual(refusal('session_blocked'));
    r.link(name, { registryStatus: null });
    await expect(r.run(agent.interrupt(name))).rejects.toEqual(refusal('not_observable'));
    // the monitor says a turn runs but the registry already shows a dialog
    r.link(name, { registryStatus: 'busy' });
    r.world(name).word = 'waiting';
    await expect(r.run(agent.interrupt(name))).rejects.toEqual(refusal('session_blocked'));
    r.world(name).word = 'busy';
    r.terminals.get(name)?.write('x');
    await expect(r.run(agent.interrupt(name))).rejects.toEqual(refusal('human_active'));
    expect(r.written(name)).toBe('x');
  });

  it('sends one ESC and waits for the turn to end; at most one in 3 seconds', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.link(name, { registryStatus: 'busy' });
    r.world(name).word = 'busy';
    const pty = r.terminals.pty(name);
    const write = pty.write.bind(pty);
    vi.spyOn(pty, 'write').mockImplementation((data) => {
      write(data);
      r.world(name).word = 'idle';
    });
    await expect(r.run(agent.interrupt(name))).resolves.toEqual({ name, sent: true, reason: 'sent' });
    expect(r.written(name)).toBe(ESC);
    r.world(name).word = 'busy';
    await expect(r.run(agent.interrupt(name))).rejects.toEqual(refusal('session_busy'));
    await r.advance(3000);
    await expect(r.run(agent.interrupt(name))).resolves.toMatchObject({ sent: true });
    expect(escs(r.written(name))).toBe(2);
  });

  it('a turn that does not end is interrupt_stalled', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.link(name, { registryStatus: 'busy' });
    r.world(name).word = 'busy';
    await expect(r.run(agent.interrupt(name))).rejects.toEqual(refusal('interrupt_stalled'));
    expect(r.written(name)).toBe(ESC);
  });
});

describe('a refused call of a grant is counted like a read (AUDSEC-F12, ADR 0118)', () => {
  type Rig = ReturnType<typeof rig>;
  const callLines = async (r: Rig) =>
    (await r.audit())
      .filter((line) => line.verb !== 'mode' && line.verb !== 'grant_create')
      .map((line) => [line.verb, line.outcome, line.count]);

  it('a loop of refusals of every changing verb is one line per verb and outcome a minute', async () => {
    const r = rig();
    const { agent } = await r.granted();
    await r.child(agent);
    for (let index = 0; index < 20; index += 1) {
      const gone = 'nobody-1';
      await expect(r.run(agent.kill(gone))).rejects.toEqual(refusal('terminal_not_found'));
      await expect(r.run(agent.prompt(gone, { text: 'x' }))).rejects.toEqual(refusal('terminal_not_found'));
      await expect(r.run(agent.interrupt(gone))).rejects.toEqual(refusal('terminal_not_found'));
      await expect(r.run(agent.note(gone, { text: 'x', ttlSeconds: 60 }))).rejects.toEqual(
        refusal('terminal_not_found'),
      );
      await expect(r.run(agent.spawn({ folder: OTHER_FOLDER }))).rejects.toEqual(refusal('grant_scope'));
    }
    expect(await callLines(r)).toEqual([['spawn', 'ok', 1]]);
    // stop writes what is still counted
    await r.run(r.plane.stop());
    expect(await callLines(r)).toEqual([
      ['spawn', 'ok', 1],
      ['kill', 'terminal_not_found', 20],
      ['prompt', 'terminal_not_found', 20],
      ['interrupt', 'terminal_not_found', 20],
      ['note', 'terminal_not_found', 20],
      ['spawn', 'grant_scope', 20],
    ]);
  });

  it('writes the counted refusals when their minute is over', async () => {
    const r = rig();
    await r.run(r.plane.start());
    const { agent } = await r.granted();
    for (let index = 0; index < 3; index += 1) {
      await expect(r.run(agent.kill('nobody-1'))).rejects.toEqual(refusal('terminal_not_found'));
    }
    await r.advance(50_000);
    expect(await callLines(r)).toEqual([]);
    await r.advance(20_000);
    expect(await callLines(r)).toEqual([['kill', 'terminal_not_found', 3]]);
  });

  it('a call that typed something and failed is its own line; the same key again typed nothing and is counted', async () => {
    const r = rig({ turnStarts: false });
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const send = () => r.run(agent.prompt(name, { text: 'hello', key: 'job-1' }));
    await expect(send()).rejects.toEqual(refusal('prompt_stalled'));
    for (let index = 0; index < 3; index += 1) await expect(send()).rejects.toEqual(refusal('prompt_stalled'));
    expect(await callLines(r)).toEqual([
      ['spawn', 'ok', 1],
      ['prompt', 'prompt_stalled', 1],
    ]);
    await r.run(r.plane.stop());
    expect((await callLines(r)).at(-1)).toEqual(['prompt', 'prompt_stalled', 3]);
  });

  it('a start that made a session and failed is its own line, with its first prompt', async () => {
    const r = rig({ turnStarts: false });
    const { agent } = await r.granted();
    await expect(r.run(agent.spawn({ prompt: 'first task' }))).rejects.toEqual(refusal('prompt_stalled'));
    expect(await callLines(r)).toEqual([
      ['prompt', 'prompt_stalled', 1],
      ['spawn', 'prompt_stalled', 1],
    ]);
  });

  it('a start whose grant ended while the process started is its own line', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const create = r.terminals.create.bind(r.terminals);
    vi.spyOn(r.terminals, 'create').mockImplementationOnce(async (request) => {
      const made = await create(request);
      r.plane.pause();
      return made;
    });
    await expect(r.run(agent.spawn({}))).rejects.toEqual(refusal('control_disabled'));
    expect((await callLines(r)).filter(([verb]) => verb === 'spawn')).toEqual([['spawn', 'control_disabled', 1]]);
  });

  it('a start whose process was spawned and that then failed is its own line, at once', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const create = vi.spyOn(r.terminals, 'create');
    for (const code of ['START_TIMEOUT', 'SPAWN_FAILED', 'SHUTTING_DOWN'] as const) {
      create.mockRejectedValueOnce(Object.assign(new TerminalError(code), { spawned: true }));
      await expect(r.run(agent.spawn({}))).rejects.toMatchObject({ code });
    }
    expect(await callLines(r)).toEqual([
      ['spawn', 'start_timeout', 1],
      ['spawn', 'spawn_failed', 1],
      ['spawn', 'shutting_down', 1],
    ]);
  });

  it('an interrupt that sent its ESC and failed is its own line', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.link(name, { registryStatus: 'busy' });
    r.world(name).word = 'busy';
    await expect(r.run(agent.interrupt(name))).rejects.toEqual(refusal('interrupt_stalled'));
    expect((await callLines(r)).at(-1)).toEqual(['interrupt', 'interrupt_stalled', 1]);
  });
});

describe('TC-CTL-67 kill, note, take over and the end of a grant', () => {
  it('kills only what the grant started', async () => {
    const r = rig();
    const person = await r.personSession();
    const { agent } = await r.granted({ named: [person] });
    const name = await r.child(agent);
    await expect(r.run(agent.kill(person))).rejects.toEqual(refusal('grant_scope'));
    await expect(r.run(agent.kill(name))).resolves.toEqual({ name });
    expect(r.terminals.list().map((s) => s.name)).toEqual([person]);
    expect(r.plane.view().controlled.map((c) => c.name)).toEqual([person]);
    expect(r.plane.startedBy(name)).toBeNull();
  });

  it('puts a short sanitized note on a session and tells the listeners', async () => {
    const r = rig();
    const { agent, grant } = await r.granted();
    const name = await r.child(agent);
    const changes = vi.fn();
    r.plane.subscribe(changes);
    const answer = await r.run(agent.note(name, { text: `${ESC}[31mrunning\u202e tests` }));
    expect(answer.expiresAt <= grant.expiresAt).toBe(true);
    expect(r.plane.view().notes).toEqual([expect.objectContaining({ name, text: '[31mrunning tests' })]);
    expect((await r.run(agent.ls())).sessions[0]?.note).toBe('[31mrunning tests');
    expect(changes).toHaveBeenCalled();
    r.plane.revoke(grant.id);
    expect(r.plane.view().notes).toEqual([]);
  });

  it('a session taken back is no longer usable, and a wait on it ends with taken_over', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.link(name, { registryStatus: 'busy' });
    const waiting = agent.wait(name, { timeoutMs: 200_000 }, new AbortController().signal);
    const ended = expect(waiting).rejects.toEqual(refusal('taken_over'));
    await r.advance(100);
    expect(r.plane.takeOver(name)).toEqual({ name, grants: 1 });
    await ended;
    await expect(r.run(agent.prompt(name, { text: 'hello' }))).rejects.toEqual(refusal('taken_over'));
    await expect(r.run(agent.kill(name))).rejects.toEqual(refusal('taken_over'));
    expect(() => r.plane.takeOver('no-such-9')).toThrow(expect.objectContaining({ code: 'terminal_not_found' }));
    expect(r.plane.view()).toMatchObject({ takenOver: [name], controlled: [] });
    expect((await r.audit()).find((line) => line.verb === 'take_over')).toMatchObject({
      session: name,
      label: 'nightly',
    });
  });

  it('Pause, revoke and expiry end the waits; a session that was started stays', async () => {
    const r = rig();
    for (const end of ['pause', 'revoke', 'off'] as const) {
      const { agent, grant } = await r.granted({ label: end });
      const name = await r.child(agent);
      r.link(name, { registryStatus: 'busy' });
      const waiting = agent.wait(name, { timeoutMs: 200_000 }, new AbortController().signal);
      const ended = expect(waiting).rejects.toEqual(refusal('control_disabled'));
      await r.advance(100);
      if (end === 'pause') r.plane.pause();
      else if (end === 'revoke') r.plane.revoke(grant.id);
      else await r.run(r.plane.setMode('off'));
      await ended;
      await expect(r.run(agent.ls())).rejects.toEqual(
        refusal(end === 'revoke' ? 'grant_required' : 'control_disabled'),
      );
      expect(r.terminals.get(name)).toBeDefined();
      if (end === 'pause') await r.run(r.plane.resume());
    }
  });
});

describe('TC-AUDSEC-45 a session that a person took back keeps nothing of a grant (AUDSEC-F15)', () => {
  it('takes the note of that session off the row, also for a grant that names it later, and no other note', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    const other = await r.child(agent);
    await r.run(agent.note(name, { text: 'left by the script' }));
    await r.run(agent.note(other, { text: 'still mine' }));
    const seen: unknown[] = [];
    r.plane.subscribe(() => seen.push(r.plane.view().notes.map((note) => note.name)));

    r.plane.takeOver(name);

    expect(r.plane.view().notes.map((note) => note.name)).toEqual([other]);
    // the listeners are told after the note went: the page never reads it again
    expect(seen.at(-1)).toEqual([other]);
    const later = await r.granted({ label: 'later', folders: [], named: [name] });
    expect((await r.run(later.agent.ls())).sessions).toEqual([expect.objectContaining({ name, note: null })]);
    // a grant that the person made afterwards may write its own
    await r.run(later.agent.note(name, { text: 'new' }));
    expect((await r.run(later.agent.ls())).sessions[0]?.note).toBe('new');
  });

  it('answers taken_over to a result that was still being read', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    await r.run(agent.prompt(name, { text: 'what is it' }));
    // the turn is over and its answer is not in the transcript yet: the read waits for it
    r.link(name, { registryStatus: 'idle' });
    const reading = agent.result(name, { turn: 'last' }, new AbortController().signal);
    const ended = expect(reading).rejects.toEqual(refusal('taken_over'));
    await r.advance(200);
    r.plane.takeOver(name);
    r.finishTurn(name, 'typed by the person afterwards');
    await r.run(ended);
  });
});

describe('TC-CTL-68 the operations of a person', () => {
  it('is off at the start: no grant, no agent operation', async () => {
    const r = rig();
    expect(r.plane.view()).toMatchObject({ mode: 'off', grants: [], controlled: [] });
    expect(r.plane.status()).toEqual({ mode: 'off', grants: 0 });
    await expect(r.run(r.plane.createScriptGrant(r.grantBody()))).rejects.toEqual(refusal('control_disabled'));
    const agent = r.plane.agent({ grantId: 'g_000000000000', kind: 'script', label: 'x', subject: null });
    await expect(r.run(agent.spawn({}))).rejects.toEqual(refusal('control_disabled'));
  });

  it('creates a grant for folders of the list and live sessions only', async () => {
    const r = rig();
    await r.run(r.plane.setMode('on'));
    await expect(r.run(r.plane.createScriptGrant(r.grantBody({ folders: ['d--unknown'] })))).rejects.toEqual(
      refusal('grant_not_found', 'unknown'),
    );
    await expect(r.run(r.plane.createScriptGrant(r.grantBody({ named: ['app-7'] })))).rejects.toEqual(
      refusal('grant_not_found', 'not_live'),
    );
    const { grant } = await r.run(r.plane.createScriptGrant(r.grantBody()));
    expect(grant.folders).toEqual([{ key: KEY, path: FOLDER }]);
    expect(r.plane.status()).toEqual({ mode: 'on', grants: 1 });
    expect(r.plane.revoke(grant.id)).toEqual({ id: grant.id });
    expect((await r.audit()).map((line) => line.verb)).toEqual(['mode', 'grant_create', 'grant_revoke']);
  });

  it('audits an expired grant and a wrong bearer', async () => {
    const r = rig();
    const { bearer } = await r.granted({ ttlSeconds: 900 });
    expect(r.plane.verify('Bearer nothing')).toMatchObject({ ok: false, reason: 'invalid' });
    r.clock.advance(901_000);
    expect(r.plane.view().grants).toEqual([]);
    expect(r.plane.verify(`Bearer ${bearer}`)).toMatchObject({ ok: false });
    await r.advance(61_000);
    const verbs = (await r.audit()).map((line) => line.verb);
    expect(verbs).toEqual(expect.arrayContaining(['grant_expire', 'auth']));
  });

  it('audits every sign-in link, also while control is off', async () => {
    const r = rig();
    const changes = vi.fn();
    r.plane.subscribe(changes);
    r.plane.accessCodeMinted();
    expect((await r.audit()).map((line) => line.verb)).toEqual(['access_code']);
    expect(r.plane.view()).toMatchObject({ mode: 'off', accessCodes: { count: 1 } });
    expect(changes).toHaveBeenCalled();
  });

  it('does not turn on, or create a grant, when the audit cannot be written', async () => {
    const r = rig();
    // a folder where the file belongs: every append fails
    mkdirSync(path.join(r.dir, 'audit', 'control.jsonl'), { recursive: true });
    await expect(r.run(r.plane.setMode('on'))).rejects.toEqual(refusal('control_disabled'));
    expect(r.plane.view()).toMatchObject({ mode: 'off', auditHealthy: false });
  });
});

describe('TC-CTL-69 drain and stop', () => {
  it('a drain ends the waits and starts nothing more', async () => {
    const r = rig();
    const { agent } = await r.granted();
    const name = await r.child(agent);
    r.link(name, { registryStatus: 'busy' });
    const waiting = agent.wait(name, { timeoutMs: 200_000 }, new AbortController().signal);
    const ended = expect(waiting).rejects.toEqual(refusal('control_disabled'));
    await r.advance(100);
    r.plane.beginDrain();
    await ended;
    r.link(name, { registryStatus: 'idle' });
    const refused = await r.run(
      Promise.allSettled([agent.spawn({}), agent.prompt(name, { text: 'hello' }), agent.interrupt(name)]),
    );
    for (const result of refused) {
      expect(result).toMatchObject({ status: 'rejected', reason: { name: 'TerminalError', code: 'SHUTTING_DOWN' } });
    }
    expect(r.written(name)).toBe('');
    expect(r.terminals.created).toHaveLength(1);
  });

  it('stop revokes every grant and writes what was still counted', async () => {
    const r = rig();
    await r.run(r.plane.start());
    const { agent } = await r.granted();
    await r.run(agent.whoami());
    await r.run(r.plane.stop());
    expect(r.plane.view().grants).toEqual([]);
    expect(readFileSync(path.join(r.dir, 'audit', 'control.jsonl'), 'utf8')).toContain('"whoami"');
    expect(vi.getTimerCount()).toBe(0);
    expect(r.monitor.listeners).toBe(0);
  });
});
