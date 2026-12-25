// Reads, and only reads, the settings files that decide whether a session started in a folder asks before it acts (ADR 0117):
// the user file and the two project files. A file that cannot be read or understood counts as permissive (fail closed). The
// report holds fixed words only: no path, no value of a file.
//
// The report judges the default mode only. Everything else that lets a session act without a question (`permissions.allow`
// rules, spike B; hooks, plugins, helper commands, environment values, project MCP servers) is not judged: `readSettingsMarks`
// fingerprints the whole files, and the control plane holds a session to what they held when the person made the grant (ADR
// 0137). Not read at all: managed (policy) settings, settings of parent folders, and the commands, skills and agents below
// `.claude`. A file with no default mode reports nothing, although the measured version then starts in `auto` mode: `modeSet`
// lets the caller tell the two apart.
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';

import { ASKING_PERMISSION_MODES } from '../terminal/command.ts';

/** A settings file is small; a larger one is not read. */
const SETTINGS_MAX_BYTES = 1024 * 1024;

export type SettingsScope = 'user' | 'project' | 'local';
export type PermissiveMode = 'bypassPermissions' | 'acceptEdits' | 'auto' | 'other';

export type SettingsFinding =
  | { readonly scope: SettingsScope; readonly issue: 'permissive_mode'; readonly mode: PermissiveMode }
  | { readonly scope: SettingsScope; readonly issue: 'unreadable' | 'invalid' };

export interface LaunchSettingsReport {
  /** A file names a mode that does not ask, or could not be checked. */
  readonly bypassLike: boolean;
  /** At least one file names a default mode. */
  readonly modeSet: boolean;
  readonly findings: readonly SettingsFinding[];
}

export interface LaunchSettingsRequest {
  /** The Claude home of the child (`CLAUDE_CONFIG_DIR` or `<home>/.claude`). */
  readonly claudeHome: string;
  /** The folder the session starts in. */
  readonly folder: string;
  /** The text of a file, null when there is no such file; it throws when the file cannot be read. Tests give their own. */
  readonly readText?: (file: string) => Promise<string | null>;
}

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'ENOTDIR');

async function readSmallFile(file: string): Promise<string | null> {
  try {
    // Before the open: opening a FIFO would wait for a writer.
    const facts = await stat(file);
    if (!facts.isFile()) throw new Error('not a file');
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(SETTINGS_MAX_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > SETTINGS_MAX_BYTES) throw new Error('too large');
      return buffer.toString('utf8', 0, length);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const own = (value: object, key: string): unknown => (Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined);

/** The default mode a settings text names: undefined for none, null when the text cannot be understood. */
function defaultModeOf(text: string): string | undefined | null {
  const body = text.replace(/^\ufeff/u, '');
  if (body.trim() === '') return undefined;
  let settings: unknown;
  try {
    settings = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObject(settings)) return null;
  const permissions = own(settings, 'permissions');
  if (permissions === undefined) return undefined;
  if (!isObject(permissions)) return null;
  const mode = own(permissions, 'defaultMode');
  return mode === undefined || typeof mode === 'string' ? mode : null;
}

const permissiveName = (mode: string): PermissiveMode =>
  mode === 'bypassPermissions' || mode === 'acceptEdits' || mode === 'auto' ? mode : 'other';

const settingsFiles = (o: LaunchSettingsRequest): readonly (readonly [SettingsScope, string])[] => [
  ['user', path.join(o.claudeHome, 'settings.json')],
  ['project', path.join(o.folder, '.claude', 'settings.json')],
  ['local', path.join(o.folder, '.claude', 'settings.local.json')],
];

export async function readLaunchSettings(request: LaunchSettingsRequest): Promise<LaunchSettingsReport> {
  const readText = request.readText ?? readSmallFile;
  const files = settingsFiles(request);
  const findings: SettingsFinding[] = [];
  let modeSet = false;
  for (const [scope, file] of files) {
    let text: string | null;
    try {
      text = await readText(file);
    } catch {
      findings.push({ scope, issue: 'unreadable' });
      continue;
    }
    if (text === null) continue;
    const mode = defaultModeOf(text);
    if (mode === null) {
      findings.push({ scope, issue: 'invalid' });
    } else if (mode !== undefined) {
      modeSet = true;
      if (!ASKING_PERMISSION_MODES.includes(mode)) {
        findings.push({ scope, issue: 'permissive_mode', mode: permissiveName(mode) });
      }
    }
  }
  return { bypassLike: findings.length > 0, modeSet, findings };
}

export interface HooksOffFinding {
  readonly scope: SettingsScope;
  readonly issue: 'hooks_disabled' | 'unreadable' | 'invalid';
}

/**
 * The settings files of a folder that turn hooks off: the hook that holds a session to its settings would not run there (ADR
 * 0137, spike B). Any file that says so counts, no precedence is guessed; a file that cannot be read or understood counts too.
 * Empty when hooks stay on. Each finding is two fixed words: no path, no value of a file.
 */
export async function readHooksOff(request: LaunchSettingsRequest): Promise<readonly HooksOffFinding[]> {
  const readText = request.readText ?? readSmallFile;
  const answers = await Promise.all(
    settingsFiles(request).map(async ([scope, file]): Promise<HooksOffFinding | null> => {
      let text: string | null;
      try {
        text = await readText(file);
      } catch {
        return { scope, issue: 'unreadable' };
      }
      const body = text?.replace(/^\ufeff/u, '').trim() ?? '';
      if (body === '') return null;
      let settings: unknown;
      try {
        settings = JSON.parse(body);
      } catch {
        return { scope, issue: 'invalid' };
      }
      if (!isObject(settings)) return { scope, issue: 'invalid' };
      const off = own(settings, 'disableAllHooks');
      return off === undefined || off === false ? null : { scope, issue: 'hooks_disabled' };
    }),
  );
  return answers.filter((finding) => finding !== null);
}

/** `mcp` is the server list of the folder (`.mcp.json`): an approved server starts with the session. */
export type SettingsFile = SettingsScope | 'mcp';

/**
 * The fingerprint of each file of a folder: a hash of its text, `unreadable`, or null when there is no such file. It holds no
 * path and no value of a file, and two reads of the same files give the same answer.
 */
export async function readSettingsMarks(
  request: LaunchSettingsRequest,
): Promise<readonly (readonly [SettingsFile, string | null])[]> {
  const readText = request.readText ?? readSmallFile;
  const files: readonly (readonly [SettingsFile, string])[] = [
    ...settingsFiles(request),
    ['mcp', path.join(request.folder, '.mcp.json')],
  ];
  return Promise.all(
    files.map(async ([name, file]) => {
      try {
        const text = await readText(file);
        return [name, text === null ? null : createHash('sha256').update(text, 'utf8').digest('hex')] as const;
      } catch {
        return [name, 'unreadable'] as const;
      }
    }),
  );
}
