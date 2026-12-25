// The security audit of agent control and restore (CAW-105, report `docs/security-audit.md`, the part of the second release),
// over HTTP. Grant probes run on the control stack (the production app and guards over the real control plane), restore probes
// on a real instance with the real user services. A test here either fails without the fix of a finding (30 to 35) or pins what
// a probe of the report found (the rest). No prompt, secret or path of a person is in this file: everything is invented.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ErrorEnvelopeSchema, routes, type RouteId } from '@mcs/shared';
import { FIXTURE_EPOCH_MS, FakeClock, makeJunction, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import {
  closeControlStacks,
  startControlStack,
  type ControlReply,
  type ControlStack,
} from './helpers/control-stack.ts';
import { closeRestoreStacks, startRestoreStack } from './helpers/restore-stack.ts';

const makeTemp = useTempDirs();
afterEach(async () => {
  await closeControlStacks();
  await closeRestoreStacks();
});

function okOf<Id extends RouteId>(id: Id, reply: ControlReply) {
  expect(reply.status, `${id}: ${reply.body}`).toBe(200);
  const schema = routes[id].response;
  if (schema === null) throw new Error(`${id} has no response schema`);
  return schema.parse(reply.json) as ReturnType<NonNullable<(typeof routes)[Id]['response']>['parse']>;
}

const errorOf = (reply: { readonly body: string }) => ErrorEnvelopeSchema.parse(JSON.parse(reply.body)).error;

/** The refusal of a child whose settings are not those the person saw when they made the grant. */
function changed(reply: ControlReply): void {
  const error = errorOf(reply);
  expect(error.code, reply.body).toBe('spawn_launch_unsafe');
  expect(error.details).toEqual([{ path: 'settings', issue: 'changed_since_grant' }]);
}

function put(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

const localSettings = (s: ControlStack): string => path.join(s.work, '.claude', 'settings.local.json');
const projectSettings = (s: ControlStack): string => path.join(s.work, '.claude', 'settings.json');

/** `claude` 2.1.358 runs any command without a question under this rule, also in `manual` mode (spike B). */
const ALLOW_BASH = { permissions: { allow: ['Bash'] } };

// ---- AUDSEC-F11: what a parent writes into a settings file ------------------------------------------------------------------------

describe('TC-AUDSEC-30 settings written after the grant cannot open a new child, whatever key opens it', () => {
  const HOOK = { hooks: [{ type: 'command', command: 'FIXTURE-command' }] };

  it.each<[string, (s: ControlStack) => string, unknown]>([
    ['an allow rule', localSettings, ALLOW_BASH],
    ['a hook', projectSettings, { hooks: { SessionStart: [HOOK] } }],
    ['an enabled plugin', projectSettings, { enabledPlugins: { 'fixture@fixture': true } }],
    ['an environment value', localSettings, { env: { FIXTURE_VALUE: '1' } }],
    ['a helper command', projectSettings, { apiKeyHelper: 'FIXTURE-command' }],
    ['a project MCP server', (s) => path.join(s.work, '.mcp.json'), { mcpServers: { fixture: { command: 'x' } } }],
    [
      'an allow rule of the user file',
      (s) => path.join(s.claudeHome, 'settings.json'),
      {
        permissions: { defaultMode: 'manual', allow: ['Bash'] },
      },
    ],
  ])('refuses the spawn after %s is written, and creates nothing', async (_what, fileOf, value) => {
    const s = await startControlStack();
    const bearer = await s.grant();
    put(fileOf(s), value);
    changed(await s.agent(bearer, 'controlSpawn', { body: { prompt: 'FIXTURE' } }));
    expect(s.terminals.created).toEqual([]);
  });
});

describe('TC-AUDSEC-31 an allow rule written between two prompts stops the next one', () => {
  it('refuses the prompt to a child, and types nothing', async () => {
    const s = await startControlStack();
    const bearer = await s.grant();
    const { name } = okOf('controlSpawn', await s.agent(bearer, 'controlSpawn', { body: { prompt: 'FIXTURE a' } }));
    s.finishTurn(name, 'FIXTURE answer');
    const typed = s.written(name);
    put(localSettings(s), ALLOW_BASH);
    changed(await s.agent(bearer, 'controlPrompt', { target: name, body: { text: 'FIXTURE b' } }));
    expect(s.written(name)).toBe(typed);
  });
});

describe('TC-AUDSEC-32 a settings file that is taken away is a change too', () => {
  it('refuses the spawn when the file that held a deny rule is gone', async () => {
    const s = await startControlStack();
    put(projectSettings(s), { permissions: { deny: ['Bash'] } });
    const bearer = await s.grant();
    rmSync(projectSettings(s));
    changed(await s.agent(bearer, 'controlSpawn'));
    expect(s.terminals.created).toEqual([]);
  });
});

describe('TC-AUDSEC-33 what stood when the person made the grant stays allowed', () => {
  it('starts and prompts over rules that were there, and a new grant or the tick takes a change', async () => {
    const s = await startControlStack();
    put(localSettings(s), ALLOW_BASH);
    const bearer = await s.grant();
    const first = okOf('controlSpawn', await s.agent(bearer, 'controlSpawn', { body: { prompt: 'FIXTURE a' } }));
    expect(first.prompt).not.toBeNull();

    put(localSettings(s), { permissions: { allow: ['Bash', 'Write'] } });
    changed(await s.agent(bearer, 'controlSpawn'));
    okOf('controlSpawn', await s.agent(await s.grant(), 'controlSpawn'));
    const ticked = await s.grant({ allowUnpromptedChildren: true });
    put(localSettings(s), { permissions: { allow: ['Bash', 'Write', 'Edit'] } });
    okOf('controlSpawn', await s.agent(ticked, 'controlSpawn'));
  });
});

describe('TC-AUDSEC-34 the folder of a named session is held to what stood when the grant was made', () => {
  it('refuses the prompt to the session of a person after its folder gained an allow rule', async () => {
    const s = await startControlStack();
    const own = await s.startTerminal();
    const bearer = await s.grant({ folders: [], named: [own] });
    put(localSettings(s), ALLOW_BASH);
    changed(await s.agent(bearer, 'controlPrompt', { target: own, body: { text: 'FIXTURE' } }));
    expect(s.written(own)).toBe('');
  });
});

// ---- AUDSEC-F13: a settings file written while a turn runs --------------------------------------------------------------------------

describe('TC-AUDSEC-43 AUDSEC-F13: the child of a grant is started held to the settings it starts with', () => {
  it('asks for a held session, and for a plain one under the tick of the person', async () => {
    const s = await startControlStack();
    okOf('controlSpawn', await s.agent(await s.grant(), 'controlSpawn'));
    okOf('controlSpawn', await s.agent(await s.grant({ allowUnpromptedChildren: true }), 'controlSpawn'));
    expect(s.terminals.requests.map((request) => request.holdSettings)).toEqual([true, false]);
  });
});

describe('TC-AUDSEC-44 AUDSEC-F13: a child that could not be held is not started', () => {
  it('refuses the spawn over settings that turn hooks off, and creates nothing', async () => {
    const s = await startControlStack();
    put(projectSettings(s), { disableAllHooks: true });
    const reply = await s.agent(await s.grant(), 'controlSpawn');
    expect(errorOf(reply)).toMatchObject({
      code: 'spawn_launch_unsafe',
      details: [{ path: 'settings.project', issue: 'hooks_disabled' }],
    });
    expect(s.terminals.created).toEqual([]);
  });
});

// ---- the audit of agent control -----------------------------------------------------------------------------------------------------

describe('TC-AUDSEC-35 AUDSEC-F12: the refused calls of a grant are counted, so a loop cannot push lines out', () => {
  it('writes one line with a count for a loop of refused kills, once its minute is over', async () => {
    const clock = new FakeClock(FIXTURE_EPOCH_MS);
    const s = await startControlStack({ clock });
    const bearer = await s.grant();
    for (let index = 0; index < 30; index += 1) {
      const reply = await s.agent(bearer, 'controlKill', { target: 'nobody-1' });
      expect(errorOf(reply).code).toBe('terminal_not_found');
    }
    const before = okOf('controlAudit', await s.human('controlAudit')).lines;
    expect(before.map((line) => line.verb)).toEqual(['mode', 'grant_create']);
    // the next line that is written takes the counted ones of a past minute along
    clock.advance(60_000);
    okOf('controlPause', await s.human('controlPause'));
    const lines = okOf('controlAudit', await s.human('controlAudit')).lines;
    expect(lines.map((line) => [line.verb, line.outcome, line.count])).toEqual([
      ['mode', 'on', 1],
      ['grant_create', 'ok', 1],
      ['kill', 'terminal_not_found', 30],
      ['pause', 'ok', 1],
    ]);
  });
});

// ---- the restore list -----------------------------------------------------------------------------------------------------------------

const iso = (ms: number): string => new Date(ms).toISOString();

/** An entry as the file holds it. */
const entry = (n: number, folder: string, at: number) => ({
  id: `r_${n.toString(16).padStart(12, '0')}`,
  sessionId: `${n.toString(16).padStart(8, '0')}-2222-4222-8222-222222222222`,
  path: folder,
  startedAt: iso(at - 3_600_000),
  lastSeenAt: iso(at - 60_000),
});

const fileOf = (at: number, entries: readonly unknown[], over: Record<string, unknown> = {}) => ({
  schema_version: 1,
  updatedAt: iso(at - 1000),
  running: false,
  runId: '0123456789ab',
  lastRun: null,
  entries,
  ...over,
});

describe('TC-AUDSEC-36 planted entries of the restore file never reach the list', () => {
  it('lists none of a UNC, device, relative or huge path, and no field of the file beyond the contract', async () => {
    const hostile = [
      '\\\\server\\share\\app',
      '\\\\?\\C:\\app',
      '\\\\.\\PhysicalDrive0',
      'work\\app',
      `C:\\${'a'.repeat(2000)}`,
      '/proc/../../../etc\u0000',
    ];
    const s = await startRestoreStack({
      plant: ({ file, folder, now }) => {
        const planted = hostile.map((bad, index) => entry(index + 1, bad, now));
        const good = { ...entry(100, folder, now), command: 'FIXTURE-command', args: ['FIXTURE-arg'] };
        put(file, fileOf(now, [...planted, good], { prompt: 'FIXTURE-planted-prompt' }));
      },
    });
    const reply = await s.get();
    const listed = routes.terminalRestorable.response.parse(JSON.parse(reply.body));
    expect(listed.entries.map((row) => row.path)).toEqual([s.folder]);
    for (const planted of ['FIXTURE-command', 'FIXTURE-arg', 'FIXTURE-planted-prompt', 'PhysicalDrive0', 'server']) {
      expect(reply.body.includes(planted), planted).toBe(false);
    }
    // the next write of the run drops what did not pass, and keeps nothing it was not told to
    const written = readFileSync(s.file, 'utf8');
    expect(written.includes('PhysicalDrive0')).toBe(false);
    expect(written.includes('FIXTURE-')).toBe(false);
  });
});

describe('TC-AUDSEC-37 a link at the place of the restore file is not written through', () => {
  it('leaves the target of the link byte for byte', async () => {
    const outside = makeTemp('audit-restore-target').path;
    let target = '';
    let before = '';
    const s = await startRestoreStack({
      plant: ({ file, folder, now }) => {
        mkdirSync(path.dirname(file), { recursive: true });
        if (process.platform === 'win32') {
          // a file link needs a right the audit account does not have: a junction is what any program can plant
          target = path.join(outside, 'kept.txt');
          writeFileSync(target, 'FIXTURE-kept');
          makeJunction(file, outside);
        } else {
          target = path.join(outside, 'list.json');
          writeFileSync(target, JSON.stringify(fileOf(now, [entry(100, folder, now)])));
          symlinkSync(target, file);
        }
        before = readFileSync(target, 'utf8');
      },
    });
    const reply = await s.get();
    expect(reply.status).toBe(200);
    await s.post({ ids: ['r_000000000064'] });
    expect(readFileSync(target, 'utf8')).toBe(before);
    expect(existsSync(s.file)).toBe(true);
    if (process.platform !== 'win32') expect(lstatSync(s.file).isSymbolicLink()).toBe(false);
  });
});

describe('TC-AUDSEC-38 a restore file of a newer version is left alone', () => {
  it('says nothing is offered, refuses no read, and never writes the file', async () => {
    let planted = '';
    const s = await startRestoreStack({
      plant: ({ file, folder, now }) => {
        planted = JSON.stringify(fileOf(now, [entry(100, folder, now)], { schema_version: 2 }));
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, planted);
      },
    });
    const listed = routes.terminalRestorable.response.parse(JSON.parse((await s.get()).body));
    expect(listed).toMatchObject({ available: false, entries: [] });
    await s.post({ ids: ['r_000000000064'] });
    expect(readFileSync(s.file, 'utf8')).toBe(planted);
    expect(existsSync(`${s.file}.bad`)).toBe(false);
  });
});
