// The frozen identifiers (ADR 0105): old and new versions meet in these names (a new CLI controls an old monitor, an old hook
// copy writes for a new server, a rollback runs old code against new files), or a file of the user holds them. A sweep that
// renames one breaks an installed product, so each literal is pinned here: by its exported constant or behaviour where there
// is one, else by the line of source that spells it. `caw.event/1` is pinned beside them: it is the first `caw.` wire id in
// the frozen `mcs.*` family (ADR 0108), new with the rename, and a sweep must not "align" it either way.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  BUILD_STAMP_FILE,
  BUNDLE_CLI_FILE,
  BUNDLE_HOOK_FILE,
  BUNDLE_SERVER_FILE,
  HOOK_MARKER,
  HOOK_SCRIPT_NAME,
  hasRuntimeMarker,
  mutexName,
  stableScriptPath,
} from '@mcs/engine';
import {
  CLI_EVENT_SCHEMA,
  CLI_SCHEMA,
  DIAGNOSTICS_SCHEMA,
  EXPORT_FORMAT,
  WAIT_EXIT_CODES,
  cliExitCode,
  controlAddress,
} from '@mcs/shared';
import { HOOK_ENVELOPE_VERSION, resolveMcsHome, spoolSegmentName } from '@mcs/shared/protocol';
import { skillFolder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as installer from '../../../install.mjs';
import { REPO } from './tracked-files.ts';

const FROZEN =
  'a frozen identifier of ADR 0105 (docs/decisions/0105-claude-agent-workspace-names-and-compatibility.md)';

const ID = '00000000-0000-4000-8000-000000000000';
const j = (...parts: string[]): string => parts.join('');
/** The host of every schema `$id` (the name of the skill before the rename, built here: the rename guard reads this file). */
const SCHEMA_IDS = j('https://', 'monitoring-', 'claude-sessions', '.local/schemas/');

function pinned(actual: unknown, expected: unknown, what: string): void {
  expect(actual, `${what} is ${FROZEN}`).toEqual(expected);
}

const read = (path: string): string => readFileSync(join(REPO, path), 'utf8');

/** The line of code that spells an identifier without an export; the snippet is code, so a comment does not satisfy it. */
function spells(path: string, snippet: string): void {
  pinned(read(path).includes(snippet), true, `\`${snippet}\` in ${path}`);
}

const ENGINE = 'runtime/packages/engine/src';

describe(`the wire identifiers (${FROZEN})`, () => {
  it('names the record that a failure points to', () => {
    expect(existsSync(join(REPO, 'docs/decisions/0105-claude-agent-workspace-names-and-compatibility.md'))).toBe(true);
    expect(() => {
      pinned('caw.cli/1', 'mcs.cli/1', 'the CLI schema');
    }).toThrow(/the CLI schema is a frozen identifier of ADR 0105/);
  });

  it('keeps the hook marker argument, by which settings entries are ours', () => {
    pinned(HOOK_MARKER, '--mcs-hook', 'the hook marker');
    spells('runtime/packages/cli/src/hook/main.ts', "argv.indexOf('--mcs-hook')");
    spells(`${ENGINE}/ingest/transcripts/normalize-record.ts`, "const OUR_HOOK_MARKER = '--mcs-hook';");
  });

  it('keeps the process identity of a server', () => {
    for (const entry of ['/x/bundle/mcs-server.mjs', '/x/packages/server/dist/main.js']) {
      pinned(hasRuntimeMarker(`node ${entry} serve --mcs-instance=${ID}`, ID), true, `the marker of ${entry}`);
    }
    spells(`${ENGINE}/ops/lifecycle.ts`, '`--mcs-instance=${instanceId}`');
  });

  it('keeps the control address of each platform', () => {
    const address = (platform: 'win32' | 'linux' | 'darwin', uid: number | null): string =>
      controlAddress(ID, { platform, tmpdir: '/tmp', uid });
    pinned(address('win32', null), `\\\\.\\pipe\\mcs-${ID}`, 'the Windows pipe');
    pinned(address('linux', 501), `\0mcs-${ID}`, 'the abstract socket');
    pinned(address('darwin', 501), `/tmp/mcs-501/${ID}.sock`, 'the socket file');
  });

  it('keeps the mutex names by which an old and a new CLI exclude each other', () => {
    for (const kind of ['task', 'bootstrap', 'settings'] as const) {
      const name = mutexName(kind, 'key');
      pinned(new RegExp(`^mcs-${kind}-[0-9a-f]{16}$`).test(name), true, `the ${kind} mutex name (${name})`);
    }
  });

  it('keeps the headers between clients and servers', () => {
    const guards = 'runtime/packages/server/src/http/guards.ts';
    spells(guards, "const MUTATION_HEADER = 'x-mcs-request';");
    spells(guards, "res.setHeader('X-MCS-Instance', opts.instanceId);");
    spells(guards, "res.setHeader('X-MCS-Runtime', opts.runtime);");
    spells('runtime/packages/web/src/data/api-client.ts', "'X-MCS-Request': '1'");
    spells(`${ENGINE}/reader/api-reader.ts`, "headers['x-mcs-instance']");
  });

  it('keeps the schema names of the outputs and files that consumers parse', () => {
    pinned(CLI_SCHEMA, 'mcs.cli/1', 'the CLI envelope');
    pinned(EXPORT_FORMAT, 'mcs.export/1', 'the export format');
    pinned(DIAGNOSTICS_SCHEMA, 'mcs.diagnostics/1', 'the diagnostics bundle');
    spells('runtime/packages/cli/src/mcp/render.ts', "export const ENVELOPE_KIND = 'mcs.mcp/1';");
    spells(`${ENGINE}/db/migrations.ts`, "insert.run(['db_format', 'mcs-monitor-db']);");
    spells('runtime/packages/web/src/lib/prefs.ts', "export const PREFS_KEY = 'mcs.ui.v3';");
    const instance = JSON.parse(read('schemas/instance.v1.schema.json')) as {
      properties: { createdBy: { pattern: string } };
    };
    const createdBy = '^mcs \\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$';
    pinned(instance.properties.createdBy.pattern, createdBy, 'createdBy of instance.json');
  });

  it('keeps the host of every schema id', () => {
    const files = readdirSync(join(REPO, 'schemas'), { recursive: true, encoding: 'utf8' }).filter((name) =>
      name.endsWith('.json'),
    );
    expect(files.length).toBeGreaterThan(80);
    const others = files.filter((name) => {
      const { $id } = JSON.parse(read(`schemas/${name}`)) as { $id?: string };
      return $id?.startsWith(SCHEMA_IDS) !== true;
    });
    pinned(others, [], 'the $id host of these schema files');
  });

  it('keeps the file names that installed hook entries and code stamps name', () => {
    pinned(BUNDLE_CLI_FILE, 'mcs-cli.mjs', 'the bundled CLI');
    pinned(BUNDLE_SERVER_FILE, 'mcs-server.mjs', 'the bundled server');
    pinned(BUNDLE_HOOK_FILE, 'mcs-hook.mjs', 'the bundled hook handler');
    pinned(BUILD_STAMP_FILE, '.mcs-build.json', 'the build stamp');
    pinned(HOOK_SCRIPT_NAME, 'mcs-hook.mjs', 'the copied hook script');
    pinned(stableScriptPath('/home/x').endsWith('/hooks/mcs-hook.mjs'), true, 'the path of the hook copy');
    pinned(existsSync(join(skillFolder(), 'scripts', 'mcs-hook.mjs')), true, 'the hook stub of the skill');
  });

  it('keeps the default name of the per-user folder, so that nothing is moved', () => {
    pinned(resolveMcsHome({ LOCALAPPDATA: 'C:/data' }, { win32: true }), 'C:/data/mcs', 'the folder on Windows');
    pinned(resolveMcsHome({ HOME: '/home/x' }, { win32: false }), '/home/x/.local/state/mcs', 'the folder on POSIX');
    pinned(resolveMcsHome({ HOME: '/h', XDG_STATE_HOME: '/state' }, { win32: false }), '/state/mcs', 'the XDG folder');
  });

  it('recognises the install marker of older releases', () => {
    pinned((installer as { LEGACY_MARKER: string }).LEGACY_MARKER, '.mcs-installed.json', 'the old install marker');
  });

  it('keeps the hook envelope, the route files and the spool format an old handler writes', () => {
    pinned(HOOK_ENVELOPE_VERSION, 1, 'the hook envelope version');
    spells(`${ENGINE}/ingest/routes-file.ts`, "join(mcsHome, 'routes', `${instanceId}.json`)");
    pinned(spoolSegmentName(Date.UTC(2026, 0, 2, 3)), 'hooks-20260102T03Z.ndjson', 'the spool segment name');
  });

  it('keeps the exit codes that scripts read', () => {
    pinned(WAIT_EXIT_CODES, { met: 0, timeout: 4, ended: 5, missing: 6 }, 'the exit codes of wait');
    pinned([cliExitCode('USAGE'), cliExitCode('TERMINALS_LIVE')], [2, 3], 'the exit codes of an error');
  });

  it('keeps the event line of the events command and its schema file', () => {
    pinned(CLI_EVENT_SCHEMA, 'caw.event/1', 'the event line');
    const text = read('schemas/event.v1.schema.json');
    pinned((JSON.parse(text) as { $id: string }).$id, `${SCHEMA_IDS}event.v1.schema.json`, 'the event schema id');
    pinned(text.includes('"const": "caw.event/1"'), true, 'the event line in its schema file');
  });
});
