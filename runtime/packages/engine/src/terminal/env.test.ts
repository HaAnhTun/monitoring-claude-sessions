import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { HostPlatform } from '../platform/host.ts';
import { buildNativeEnv, buildTerminalEnv, envValue, type EnvSource } from './env.ts';
import { TERM_PROGRAM } from './limits.ts';

const build = (source: EnvSource, platform: HostPlatform = 'win32', keep: readonly string[] = []) =>
  buildTerminalEnv(source, { keep, platform });

describe('TC-UNIT-03 buildTerminalEnv: names that are stripped', () => {
  const STRIPPED = [
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_X',
    'CLAUDECODE',
    'CLAUDE_SESSION_ID',
    'NO_COLOR',
    'FORCE_COLOR',
    'CAW_HOOK_DISABLE',
    'MCS_HOOK_DISABLE',
  ];

  it.each(STRIPPED)('drops %s', (name) => {
    expect(build({ [name]: '1', KEEP_ME: 'yes' })).not.toHaveProperty(name);
    expect(build({ [name]: '1', KEEP_ME: 'yes' }, 'linux')).not.toHaveProperty(name);
  });

  it.each(STRIPPED)('on win32 the strip list is case-insensitive: %s in lower and mixed case', (name) => {
    const lower = name.toLowerCase();
    const mixed = name.charAt(0) + name.slice(1).toLowerCase();
    const out = build({ [lower]: '1', [mixed]: '2', KEEP_ME: 'yes' }, 'win32');
    expect(Object.keys(out).filter((key) => key.toUpperCase() === name)).toEqual([]);
    expect(out['KEEP_ME']).toBe('yes');
  });

  it.each(STRIPPED)('elsewhere the strip list is exact: %s in lower case survives on linux and darwin', (name) => {
    const lower = name.toLowerCase();
    for (const platform of ['linux', 'darwin', 'other'] as const) {
      expect(build({ [lower]: '1' }, platform)[lower]).toBe('1');
    }
  });

  it('keeps names that only look like the stripped ones', () => {
    const lookalikes = {
      CLAUDE_CODE: 'a',
      CLAUDE_CODEX: 'b',
      CLAUDECODEX: 'c',
      MY_CLAUDE_CODE_X: 'd',
      CLAUDE_CONFIG_DIR: 'e',
      CLAUDE_SESSION: 'f',
      ANTHROPIC_API_KEY: 'g',
      ANTHROPIC_BASE_URL: 'h',
      MCS_HOME: 'i',
      NOT_MCS_HOOK_DISABLE: 'j',
      NO_COLORS: 'k',
    };
    const out = build(lookalikes);
    for (const [name, value] of Object.entries(lookalikes)) expect(out[name], name).toBe(value);
  });

  it('passes everything else through, PATH and SystemRoot included', () => {
    const out = build({ PATH: 'C:\\bin', SystemRoot: 'C:\\Windows', CLAUDE_CONFIG_DIR: 'C:\\cfg', LANG: 'en' });
    expect(out['PATH']).toBe('C:\\bin');
    expect(out['SystemRoot']).toBe('C:\\Windows');
    expect(out['CLAUDE_CONFIG_DIR']).toBe('C:\\cfg');
    expect(out['LANG']).toBe('en');
  });
});

describe('TC-UNIT-03 buildTerminalEnv: the keep list (terminal.envKeep)', () => {
  it('keeps a stripped name that is listed', () => {
    const out = build({ CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_OTHER: '2', CLAUDECODE: '1' }, 'linux', [
      'CLAUDE_CODE_USE_BEDROCK',
    ]);
    expect(out['CLAUDE_CODE_USE_BEDROCK']).toBe('1');
    expect(out).not.toHaveProperty('CLAUDE_CODE_OTHER');
    expect(out).not.toHaveProperty('CLAUDECODE');
  });

  it('on win32 a listed name matches in any case, and keeps the spelling of the source', () => {
    const out = build({ claude_code_use_bedrock: '1', No_Color: '1' }, 'win32', ['CLAUDE_CODE_USE_BEDROCK']);
    expect(out['claude_code_use_bedrock']).toBe('1');
    expect(out).not.toHaveProperty('No_Color');
  });

  it('elsewhere a listed name matches exactly', () => {
    const out = build({ claude_code_use_bedrock: '1', CLAUDE_CODE_USE_BEDROCK: '2' }, 'linux', [
      'CLAUDE_CODE_USE_BEDROCK',
    ]);
    expect(out['CLAUDE_CODE_USE_BEDROCK']).toBe('2');
    expect(out['claude_code_use_bedrock']).toBe('1');
  });

  it('can keep the plain strip-list names too', () => {
    const out = build({ NO_COLOR: '1', MCS_HOOK_DISABLE: '1', CLAUDE_SESSION_ID: 'x' }, 'win32', [
      'NO_COLOR',
      'MCS_HOOK_DISABLE',
    ]);
    expect(out['NO_COLOR']).toBe('1');
    expect(out['MCS_HOOK_DISABLE']).toBe('1');
    expect(out).not.toHaveProperty('CLAUDE_SESSION_ID');
  });
});

describe('TC-UNIT-03 buildTerminalEnv: the values it sets', () => {
  it('sets TERM, COLORTERM and TERM_PROGRAM', () => {
    const out = build({});
    expect(out['TERM']).toBe('xterm-256color');
    expect(out['COLORTERM']).toBe('truecolor');
    expect(out['TERM_PROGRAM']).toBe('CAW');
    expect(TERM_PROGRAM).toBe('CAW');
  });

  it('replaces what the server environment had, TERM_PROGRAM of another terminal included', () => {
    const out = build({ TERM: 'dumb', COLORTERM: '', TERM_PROGRAM: 'vscode' }, 'linux');
    expect(out['TERM']).toBe('xterm-256color');
    expect(out['COLORTERM']).toBe('truecolor');
    expect(out['TERM_PROGRAM']).toBe('CAW');
  });

  it('on win32 a key of another case is replaced, never left next to the new one', () => {
    const out = build({ Term: 'dumb', colorterm: '24bit', Term_Program: 'vscode' }, 'win32');
    expect(Object.keys(out).filter((key) => key.toUpperCase() === 'TERM')).toEqual(['TERM']);
    expect(Object.keys(out).filter((key) => key.toUpperCase() === 'COLORTERM')).toEqual(['COLORTERM']);
    expect(Object.keys(out).filter((key) => key.toUpperCase() === 'TERM_PROGRAM')).toEqual(['TERM_PROGRAM']);
    expect(out['TERM']).toBe('xterm-256color');
  });

  it('elsewhere a key of another case is a different variable and stays', () => {
    const out = build({ term: 'dumb' }, 'linux');
    expect(out['term']).toBe('dumb');
    expect(out['TERM']).toBe('xterm-256color');
  });

  it('sets NoDefaultCurrentDirectoryInExePath=1 so cmd.exe never runs a planted node.cmd of the project folder', () => {
    expect(build({})['NoDefaultCurrentDirectoryInExePath']).toBe('1');
    expect(build({}, 'linux')['NoDefaultCurrentDirectoryInExePath']).toBe('1');
  });

  it('on win32 replaces a server value of that variable whatever its case', () => {
    const out = build({ nodefaultcurrentdirectoryinexepath: '0' }, 'win32');
    expect(Object.keys(out).filter((key) => key.toUpperCase() === 'NODEFAULTCURRENTDIRECTORYINEXEPATH')).toEqual([
      'NoDefaultCurrentDirectoryInExePath',
    ]);
    expect(out['NoDefaultCurrentDirectoryInExePath']).toBe('1');
  });
});

describe('TC-UNIT-03 buildTerminalEnv: entries that cannot reach a child', () => {
  it('drops an undefined value, a NUL in the name or the value, an empty name and a name with "="', () => {
    const out = build({
      GOOD: 'fine',
      GONE: undefined,
      'A=B': 'x',
      '=C:': 'x',
      '': 'x',
      'BAD\u0000NAME': 'x',
      NUL_VALUE: 'a\u0000b',
    });
    expect(out['GOOD']).toBe('fine');
    for (const name of ['GONE', 'A=B', '=C:', '', 'BAD\u0000NAME', 'NUL_VALUE']) {
      expect(Object.keys(out), JSON.stringify(name)).not.toContain(name);
    }
    expect(Object.keys(out).filter((key) => key.includes('=') || key.includes('\u0000') || key === '')).toEqual([]);
  });

  it('keeps an empty value', () => {
    expect(build({ EMPTY: '' })['EMPTY']).toBe('');
  });

  it('on win32 keeps the first spelling of two keys that differ only in case', () => {
    const out = build({ Path: 'first', PATH: 'second', path: 'third' }, 'win32');
    expect(Object.keys(out).filter((key) => key.toUpperCase() === 'PATH')).toEqual(['Path']);
    expect(out['Path']).toBe('first');
  });

  it('elsewhere keeps both', () => {
    const out = build({ Path: 'first', PATH: 'second' }, 'linux');
    expect(out['Path']).toBe('first');
    expect(out['PATH']).toBe('second');
  });

  it('does not mutate its input and returns a new object', () => {
    const source = Object.freeze({ A: '1', CLAUDECODE: '1', TERM: 'dumb' });
    const before = JSON.stringify(source);
    const out = build(source);
    expect(JSON.stringify(source)).toBe(before);
    expect(out).not.toBe(source);
    out['A'] = 'changed';
    expect(source.A).toBe('1');
  });

  it('a variable named __proto__ is data, never the prototype of the result', () => {
    const source: Record<string, string> = JSON.parse('{"__proto__":"x","OK":"1"}') as Record<string, string>;
    const out = build(source);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toContain('__proto__');
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toBe('x');
    expect(out['OK']).toBe('1');
  });
});

describe('TC-UNIT-03 envValue', () => {
  it('on win32 finds a name in any case and prefers the exact spelling', () => {
    expect(envValue({ Path: 'a' }, 'PATH', 'win32')).toBe('a');
    expect(envValue({ pathext: '.EXE' }, 'PATHEXT', 'win32')).toBe('.EXE');
    expect(envValue({ Path: 'a', PATH: 'b' }, 'PATH', 'win32')).toBe('b');
    expect(envValue({}, 'PATH', 'win32')).toBeUndefined();
  });

  it('elsewhere is exact', () => {
    expect(envValue({ Path: 'a' }, 'PATH', 'linux')).toBeUndefined();
    expect(envValue({ PATH: 'b' }, 'PATH', 'linux')).toBe('b');
  });
});

describe('CAW-145 buildNativeEnv: the environment of a window of a native terminal', () => {
  const native = (source: EnvSource, platform: HostPlatform = 'win32', keep: readonly string[] = []) =>
    buildNativeEnv(source, { keep, platform });

  it.each(['CLAUDE_CODE_ENTRYPOINT', 'CLAUDECODE', 'CLAUDE_SESSION_ID', 'CAW_HOOK_DISABLE', 'MCS_HOOK_DISABLE'])(
    'drops %s',
    (name) => {
      expect(native({ [name]: '1', KEEP_ME: 'yes' })).not.toHaveProperty(name);
      expect(native({ [name]: '1', KEEP_ME: 'yes' }, 'linux')).not.toHaveProperty(name);
      expect(native({ [name.toLowerCase()]: '1' }, 'win32')).not.toHaveProperty(name.toLowerCase());
      expect(native({ [name]: '1' }, 'win32', [name])).toHaveProperty(name, '1');
    },
  );

  it('keeps NO_COLOR and FORCE_COLOR as the person set them, unlike the in-app terminal', () => {
    const out = native({ NO_COLOR: '1', FORCE_COLOR: '3' });
    expect(out['NO_COLOR']).toBe('1');
    expect(out['FORCE_COLOR']).toBe('3');
    expect(build({ NO_COLOR: '1', FORCE_COLOR: '3' })).not.toHaveProperty('NO_COLOR');
  });

  it('sets none of TERM, COLORTERM and TERM_PROGRAM: the terminal of the person sets its own', () => {
    const out = native({ PATH: 'C:\bin', Path: 'x' });
    for (const name of ['TERM', 'COLORTERM', 'TERM_PROGRAM']) expect(out, name).not.toHaveProperty(name);
    expect(out['PATH']).toBe('C:\bin');
  });

  it('sets NoDefaultCurrentDirectoryInExePath over any value and keeps the rest of the environment', () => {
    const out = native({ NoDefaultCurrentDirectoryInExePath: '0', PATH: 'C:\bin', OTHER: 'v', gone: undefined });
    expect(out['NoDefaultCurrentDirectoryInExePath']).toBe('1');
    expect(out['OTHER']).toBe('v');
    expect(out).not.toHaveProperty('gone');
    expect(Object.keys(out).filter((key) => key.toLowerCase() === 'nodefaultcurrentdirectoryinexepath')).toHaveLength(
      1,
    );
  });

  it('does not change the input and buildTerminalEnv keeps its own result', () => {
    const source = { CLAUDECODE: '1', NO_COLOR: '1', TERM: 'dumb' };
    native(source);
    expect(source).toEqual({ CLAUDECODE: '1', NO_COLOR: '1', TERM: 'dumb' });
    expect(build(source)).toEqual({
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM,
      NoDefaultCurrentDirectoryInExePath: '1',
      CAW_ENV: '1',
    });
  });
});

// ---- CAW-80: the identity of the parent terminal and the session marker (ADR 0115) ---------------------------------------------

/** What the terminal that started the server says about itself. A session of this app is not inside that terminal. */
const PARENT_IDENTITY = [
  'WT_SESSION',
  'WT_PROFILE_ID',
  'ITERM_SESSION_ID',
  'TERM_SESSION_ID',
  'KITTY_WINDOW_ID',
  'WEZTERM_PANE',
  'TMUX',
  'TMUX_PANE',
  'TERM_PROGRAM_VERSION',
];

describe('CAW-80 buildTerminalEnv: the identity of the parent terminal', () => {
  it.each(PARENT_IDENTITY)('drops %s, on win32 in any case and elsewhere exactly', (name) => {
    const lower = name.toLowerCase();
    expect(build({ [name]: 'x' })).not.toHaveProperty(name);
    expect(build({ [lower]: 'x' })).not.toHaveProperty(lower);
    for (const platform of ['linux', 'darwin', 'other'] as const) {
      expect(build({ [name]: 'x' }, platform)).not.toHaveProperty(name);
      expect(build({ [lower]: 'x' }, platform)[lower]).toBe('x');
    }
  });

  it.each(PARENT_IDENTITY)('keeps %s when terminal.envKeep lists it', (name) => {
    expect(build({ [name]: 'x' }, 'win32', [name.toLowerCase()])[name]).toBe('x');
    expect(build({ [name]: 'x' }, 'linux', [name])[name]).toBe('x');
    expect(build({ [name]: 'x' }, 'linux', [name.toLowerCase()])).not.toHaveProperty(name);
  });

  it('keeps names that only look like them', () => {
    const lookalikes = {
      WT_SESSIONS: 'a',
      MY_TMUX: 'b',
      TMUX_PANES: 'c',
      TMUX_TMPDIR: 'd',
      KITTY_WINDOW: 'e',
      WEZTERM_PANE_ID: 'f',
      TERM_SESSION: 'g',
    };
    const out = build(lookalikes);
    for (const [name, value] of Object.entries(lookalikes)) expect(out[name], name).toBe(value);
  });

  it('a native window keeps them: the terminal of the person sets its own', () => {
    for (const name of PARENT_IDENTITY) {
      expect(buildNativeEnv({ [name]: 'x' }, { keep: [], platform: 'win32' })[name]).toBe('x');
    }
  });
});

describe('CAW-80 buildTerminalEnv: the session marker', () => {
  const named = (source: EnvSource, terminalName?: string, platform: HostPlatform = 'win32', keep: string[] = []) =>
    buildTerminalEnv(source, { keep, platform, ...(terminalName === undefined ? {} : { terminalName }) });
  const markers = (env: Record<string, string>) =>
    Object.keys(env).filter((key) => ['CAW_ENV', 'CAW_TERMINAL'].includes(key.toUpperCase()));

  it('sets CAW_ENV=1 and CAW_TERMINAL to the name of the session', () => {
    const out = named({}, 'api-1');
    expect(out['CAW_ENV']).toBe('1');
    expect(out['CAW_TERMINAL']).toBe('api-1');
  });

  it('on win32 replaces an inherited marker of any case', () => {
    const out = named({ caw_env: '0', Caw_Terminal: 'other' }, 'api-1');
    expect(markers(out)).toEqual(['CAW_ENV', 'CAW_TERMINAL']);
    expect(out['CAW_ENV']).toBe('1');
    expect(out['CAW_TERMINAL']).toBe('api-1');
  });

  it('elsewhere replaces the exact name, and a name of another case is another variable', () => {
    const out = named({ CAW_TERMINAL: 'other', caw_terminal: 'theirs' }, 'api-1', 'linux');
    expect(out['CAW_TERMINAL']).toBe('api-1');
    expect(out['caw_terminal']).toBe('theirs');
  });

  it.each([undefined, '', 'two words', 'a/b', 'a\n', 'x'.repeat(65)])(
    'sets no CAW_TERMINAL for the name %j and drops the inherited one, whatever envKeep says',
    (terminalName) => {
      const out = named({ CAW_TERMINAL: 'other', CAW_ENV: '0' }, terminalName, 'win32', ['CAW_TERMINAL', 'CAW_ENV']);
      expect(markers(out)).toEqual(['CAW_ENV']);
      expect(out['CAW_ENV']).toBe('1');
    },
  );

  it('accepts a name of 64 characters', () => {
    expect(named({}, 'x'.repeat(64))['CAW_TERMINAL']).toBe('x'.repeat(64));
  });

  it('a native window carries no marker: it is not a terminal of the app', () => {
    const out = buildNativeEnv(
      { caw_env: '1', CAW_TERMINAL: 'other', KEEPME: 'k' },
      { keep: ['CAW_TERMINAL'], platform: 'win32' },
    );
    expect(markers(out)).toEqual([]);
    expect(out['KEEPME']).toBe('k');
  });

  it('the variables that differ between the server and the child are exactly the documented set', () => {
    const stripped = [
      ...PARENT_IDENTITY,
      'CLAUDE_CODE_X',
      'CLAUDECODE',
      'CLAUDE_SESSION_ID',
      'NO_COLOR',
      'FORCE_COLOR',
      'CAW_HOOK_DISABLE',
      'MCS_HOOK_DISABLE',
    ];
    const replaced = [
      'TERM',
      'COLORTERM',
      'TERM_PROGRAM',
      'NoDefaultCurrentDirectoryInExePath',
      'CAW_ENV',
      'CAW_TERMINAL',
    ];
    const source: Record<string, string> = { PATH: 'C:\\bin', LANG: 'en', ANTHROPIC_API_KEY: 'k', WT_SESSIONS: 's' };
    for (const name of [...stripped, ...replaced]) source[name] = 'parent';
    const before = { ...source };
    const out = named(source, 'api-1');
    const names = new Set([...Object.keys(source), ...Object.keys(out)]);
    const differing = [...names].filter((name) => source[name] !== out[name]);
    expect(differing.sort()).toEqual([...stripped, ...replaced].sort());
    expect(source).toEqual(before);
  });
});

describe('TC-SPN-02 the session marker is a hint, never an authorization (ADR 0115)', () => {
  const packages = resolve(import.meta.dirname, '..', '..', '..');

  /** Production sources below a folder; tests, their helpers and the test-only package are not the product. */
  const sources = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return entry.name === 'test' ? [] : sources(path);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    });

  it('is named by the list of variables and the code that sets it, and by no other code of the product', () => {
    const naming = ['shared', 'engine', 'server', 'cli', 'web']
      .flatMap((name) => sources(join(packages, name, 'src')))
      .filter((file) => /\bCAW_(?:ENV|TERMINAL)\b/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(packages, file).split(sep).join('/'));

    // the list of documented variables, the builder of the child environment, and the one reader ADR 0119 (decision 8) added:
    // the cosmetic guard of the command line. The server never reads either name.
    expect(naming).toEqual(['shared/src/env.ts', 'engine/src/terminal/env.ts', 'cli/src/main.ts']);

    // the command line reads the session name once, for that guard, and never the other marker
    const cli = readFileSync(join(packages, 'cli', 'src', 'main.ts'), 'utf8');
    expect(cli.match(/process\.env\[[^\]]*CAW_[^\]]*\]/g)).toEqual(["process.env['CAW_TERMINAL']"]);
    expect(cli).not.toMatch(/\bCAW_ENV\b/);
  });
});
