// Texts that went stale once (CAW-208), each held to the code it describes: a change of the code fails here until the text
// says the same. The sources are read as text, so no build is needed.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

const RUNTIME = resolve(import.meta.dirname, '..', '..');
const REPO = resolve(RUNTIME, '..');

const read = (path: string): string => readFileSync(join(REPO, path), 'utf8').replaceAll('\r\n', '\n');

/** The one paragraph, list item or table row that starts with `start`, with its wrapped lines joined. */
function blockOf(text: string, start: string): string {
  const found = text
    .replaceAll(/\n {2,}/g, ' ')
    .split('\n')
    .filter((line) => line.startsWith(start));
  expect(found, start).toHaveLength(1);
  return found[0] ?? '';
}

/** Each command of a usage text with its flags; an indented line continues the command above it. */
function flagsByCommand(usage: string): Record<string, string[]> {
  const commands: Record<string, string[]> = {};
  let current: string[] = [];
  for (const line of usage.split('\n')) {
    const command = /cli\.js (\w+)/.exec(line)?.[1];
    if (command !== undefined) current = commands[command] = [];
    current.push(...(line.match(/--[a-z][a-z-]*/g) ?? []));
  }
  return Object.fromEntries(Object.entries(commands).map(([name, flags]) => [name, flags.sort()]));
}

describe('CHANGELOG.md and the web bundle budgets', () => {
  it('states every limit the build enforces, and no other figure', async () => {
    const script = join(RUNTIME, 'packages', 'web', 'scripts', 'check-bundle-budget.mjs');
    const { LIMITS } = (await import(pathToFileURL(script).href)) as {
      LIMITS: {
        initialJs: number;
        allJs: number;
        terminalJs: number;
        terminalGpuJs: number;
        layoutJs: number;
        css: number;
      };
    };
    const bullet = blockOf(read('CHANGELOG.md'), '- The web bundle budgets');
    const kb = (bytes: number): string => `${String(bytes / 1000)} kB`;
    const stated = [
      `initial JavaScript ${kb(LIMITS.initialJs)}`,
      `all JavaScript ${kb(LIMITS.allJs)}`,
      `GPU renderer chunk ${kb(LIMITS.terminalGpuJs)}`,
      `terminal chunk ${kb(LIMITS.terminalJs)}`,
      `layout chunk ${kb(LIMITS.layoutJs)}`,
      `CSS ${kb(LIMITS.css)}`,
    ];
    for (const part of stated) expect(bullet).toContain(part);
    expect(bullet.match(/\d+ kB/g)).toHaveLength(Object.keys(LIMITS).length);
  });
});

describe('design 06 section 6.4 and the testkit command line', () => {
  it('lists every command with the flags of its usage text', () => {
    const usage = /const USAGE = `([^`]*)`/.exec(read('runtime/packages/testkit/src/cli.ts'))?.[1] ?? '';
    const section = read('docs/design/06-panels-parity-platform.md').split('\n### 6.4 ')[1]?.split('\n### ')[0] ?? '';
    const documented = /\n```\n([\s\S]*?)\n```/.exec(section)?.[1] ?? '';

    expect(Object.keys(flagsByCommand(usage))).toEqual(['list', 'demo', 'scenario', 'big']);
    expect(flagsByCommand(documented.replaceAll('runtime/packages/testkit/dist/', ''))).toEqual(flagsByCommand(usage));
  });
});

describe('ADR 0077 point 4, the SEC-24 row and the SEC-24 test', () => {
  const suite = read('runtime/tests/security/secrets-never-read.test.ts');

  it('names in the ADR the two lists of files the static check allows', () => {
    const point = blockOf(
      read('docs/decisions/0077-hardening-tests-e2e-accessibility-security-resilience.md'),
      '4. **Real settings are never read.**',
    );
    const lists = ['CLAUDE_SETTINGS_NAMED_IN', 'LAYOUT_SWITCH_NAMED_IN'];
    for (const list of lists) {
      expect(point).toContain(`\`${list}\``);
      expect(suite).toContain(`const ${list} = [`);
    }
  });

  it('describes in the SEC-24 row decoys and the layout store, and no hash of a real file', () => {
    const row = blockOf(read('docs/design/05-tooling-testing-security.md'), '| SEC-24 |');
    expect(row).toContain('decoy');
    expect(row).toContain('layout');
    expect(row).not.toContain('hash');
  });

  it('claims nowhere in design 05 that the suite compares a real settings file', () => {
    const design = read('docs/design/05-tooling-testing-security.md').replaceAll(/\s+/g, ' ');
    expect(design).not.toContain('real user settings file is byte-identical');
  });
});

describe('the right click hint of the terminal', () => {
  it('promises a paste only when the page may read the clipboard, which the server can forbid', () => {
    const catalogue = read('runtime/packages/web/src/i18n/messages/en.ts');
    const hint = /'settings\.prefs\.rightClick\.hint':\s*'([^']*)'/.exec(catalogue)?.[1] ?? '';
    expect(hint).toContain('pastes only when the page may read the clipboard');
    expect(hint).toContain('browser menu, which has Paste');
  });

  it('qualifies the paste in the name of the option, in both languages', () => {
    const label = (language: string): string =>
      /'settings\.prefs\.rightClick\.smart':\s*'([^']*)'/.exec(
        read(`runtime/packages/web/src/i18n/messages/${language}.ts`),
      )?.[1] ?? '';
    expect(label('en')).toBe('Copy the selection, or paste if allowed');
    expect(label('vi')).toBe('Sao chép vùng chọn, hoặc dán nếu được phép');
  });
});
