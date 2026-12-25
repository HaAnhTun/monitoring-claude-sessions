// Publication hygiene (ADR 0063 item 6, ADR 0075 decision 5): one MIT text at the repository root and inside the skill
// folder (the plugin cache copies only that folder), the SPDX id `MIT` in every manifest, third-party notices that name all
// third-party code of the bundle, and decision records without a path of the machine they were written on.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { skillFolder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as noticesModule from '../../scripts/bundle-notices.mjs';
// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as patternsModule from '../../scripts/private-patterns.mjs';

const { EMBEDDED_NOTICES } = noticesModule as { EMBEDDED_NOTICES: readonly { name: string }[] };
const { findPrivate } = patternsModule as {
  findPrivate: (text: string) => { rule: string }[];
};

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const RUNTIME = join(REPO, 'runtime');
const SKILLDIR = skillFolder();
const BUNDLE = join(SKILLDIR, 'bundle');

const read = (file: string): string => readFileSync(file, 'utf8');
const readJson = (file: string): Record<string, unknown> => JSON.parse(read(file)) as Record<string, unknown>;

/** ADR 0075 names `LICENSE.txt`; a second licence file beside it would be a second text to keep in step. */
const ROOT_LICENSES = ['LICENSE', 'LICENSE.txt'].map((name) => join(REPO, name)).filter((file) => existsSync(file));
const SKILL_LICENSE = join(SKILLDIR, 'LICENSE.txt');

/** The text of the SPDX licence `MIT` after its title and copyright line, one paragraph per entry. */
const MIT_BODY = [
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated ' +
    'documentation files (the "Software"), to deal in the Software without restriction, including without limitation the ' +
    'rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to ' +
    'permit persons to whom the Software is furnished to do so, subject to the following conditions:',
  'The above copyright notice and this permission notice shall be included in all copies or substantial portions of the ' +
    'Software.',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE ' +
    'WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS ' +
    'OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR ' +
    'OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.',
];

describe('the licence files', () => {
  it('stand at the repository root and in the skill folder with the same bytes', () => {
    expect(ROOT_LICENSES).toEqual([join(REPO, 'LICENSE.txt')]);
    expect(existsSync(SKILL_LICENSE), 'LICENSE.txt of the skill folder').toBe(true);
    expect(readFileSync(SKILL_LICENSE).equals(readFileSync(ROOT_LICENSES[0]!))).toBe(true);
  });

  it('hold the MIT text with one copyright line', () => {
    const [title, holder, ...body] = read(SKILL_LICENSE)
      .trim()
      .split(/\n{2,}/)
      .map((paragraph) => paragraph.replaceAll('\n', ' '));
    expect(title).toBe('MIT License');
    expect(holder).toMatch(/^Copyright \(c\) \d{4} \S.*$/);
    expect(body).toEqual(MIT_BODY);
  });
});

describe('the SPDX id', () => {
  const workspaces = ['', ...(readJson(join(RUNTIME, 'package.json'))['workspaces'] as string[])];

  it('is MIT in plugin.json and in every marketplace entry', () => {
    expect(readJson(join(REPO, '.claude-plugin', 'plugin.json'))['license']).toBe('MIT');
    const marketplace = readJson(join(REPO, '.claude-plugin', 'marketplace.json'));
    const entries = marketplace['plugins'] as Record<string, unknown>[];
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry['license'], String(entry['name'])).toBe('MIT');
  });

  it('is MIT in every package.json of the workspace and in the lockfile', () => {
    expect(workspaces.length).toBeGreaterThan(5);
    const lock = readJson(join(RUNTIME, 'package-lock.json'))['packages'] as Record<string, { license?: string }>;
    for (const folder of workspaces) {
      const name = folder === '' ? 'runtime' : folder;
      expect(readJson(join(RUNTIME, folder, 'package.json'))['license'], `${name}/package.json`).toBe('MIT');
      expect(lock[folder]?.license, `package-lock.json entry of ${name}`).toBe('MIT');
    }
  });
});

// ---- the third-party notices ------------------------------------------------------------------------------------------

interface LockEntry {
  name?: string;
  version?: string;
  dev?: boolean;
  link?: boolean;
  resolved?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}
type Lock = Record<string, LockEntry>;

/** The `name version` lines that open the blocks of a notices file. */
function noticeHeads(text: string): string[] {
  return text
    .split(`${'-'.repeat(78)}\n`)
    .slice(1)
    .map((block) => block.split('\n')[0]!);
}

/**
 * The third-party `name version` pairs of the production dependencies of `@mcs/web`, recomputed here without the code of the
 * bundle pipeline: the web bundle is minified, so its closure is the only record of what it holds.
 */
function webClosure(lock: Lock): string[] {
  const resolveFrom = (from: string, name: string): string | null => {
    for (let dir = from; ; dir = dir.slice(0, Math.max(dir.lastIndexOf('/node_modules/'), 0))) {
      const key = dir === '' ? `node_modules/${name}` : `${dir}/node_modules/${name}`;
      if (lock[key] !== undefined) return key;
      if (dir === '') return null;
    }
  };
  const found = new Set<string>();
  const seen = new Set<string>();
  const queue = ['packages/web'];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    let key = next;
    if (lock[key]?.link === true) key = lock[key]!.resolved!;
    const entry = lock[key];
    if (entry === undefined || entry.dev === true || seen.has(key)) continue;
    seen.add(key);
    if (key.includes('node_modules/')) {
      const name = entry.name ?? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
      found.add(`${name} ${entry.version}`);
    }
    const peers = Object.keys(entry.peerDependencies ?? {}).filter(
      (name) => entry.peerDependenciesMeta?.[name]?.optional !== true,
    );
    const names = [...Object.keys({ ...entry.dependencies, ...entry.optionalDependencies }), ...peers];
    for (const name of names) {
      const dependency = resolveFrom(key, name);
      if (dependency !== null) queue.push(dependency);
    }
  }
  return [...found].sort();
}

/** The packages whose modules rolldown wrote into the Node bundles (`//#region npm/<name>/...`). */
function bundledModules(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(BUNDLE).filter((name) => name.endsWith('.mjs'))) {
    for (const match of read(join(BUNDLE, file)).matchAll(/^\s*\/\/#region npm\/((?:@[^/\s]+\/)?[^/\s]+)\//gm)) {
      names.add(match[1]!);
    }
  }
  return [...names].sort();
}

/** `name version` of every native package the bundle ships under `native/<target>/`. */
function nativePackages(): string[] {
  return readdirSync(join(BUNDLE, 'native')).map((target) => {
    const manifest = readJson(join(BUNDLE, 'native', target, 'package.json'));
    return `${String(manifest['name'])} ${String(manifest['version'])}`;
  });
}

/** What the bundle holds and `heads` does not name. */
function unnamed(heads: readonly string[], lock: Lock): string[] {
  const full = new Set(heads);
  const names = new Set(heads.map((head) => head.slice(0, head.lastIndexOf(' '))));
  return [
    ...webClosure(lock).filter((pair) => !full.has(pair)),
    ...nativePackages().filter((pair) => !full.has(pair)),
    ...bundledModules().filter((name) => !names.has(name)),
    ...EMBEDDED_NOTICES.map((entry) => entry.name).filter((name) => !names.has(name)),
  ];
}

describe('the third-party notices of the bundle', () => {
  const heads = noticeHeads(read(join(BUNDLE, 'THIRD-PARTY-NOTICES.txt')));
  const lock = readJson(join(RUNTIME, 'package-lock.json'))['packages'] as Lock;

  it('name every third-party package of the bundle and every embedded library', () => {
    // guards against a recomputation that finds nothing and passes for that reason
    expect(webClosure(lock).length).toBeGreaterThan(8);
    expect(bundledModules().length).toBeGreaterThan(20);
    expect(nativePackages().length).toBeGreaterThan(0);
    expect(unnamed(heads, lock)).toEqual([]);
  });

  it('are refused when one package is left out', () => {
    for (const name of ['react', 'express', '@lydell/node-pty-win32-x64']) {
      const without = heads.filter((head) => !head.startsWith(`${name} `));
      expect(without.length, name).toBeLessThan(heads.length);
      expect(
        unnamed(without, lock).some((missing) => missing === name || missing.startsWith(`${name} `)),
        name,
      ).toBe(true);
    }
  });
});

// ---- private data -----------------------------------------------------------------------------------------------------

/** `file:line rule` of every hit of `rules`; the value itself is never printed. */
function privateLines(file: string, rules: readonly string[]): string[] {
  return read(file)
    .split('\n')
    .flatMap((line, index) =>
      findPrivate(line)
        .filter((hit) => rules.includes(hit.rule))
        .map((hit) => `${file.slice(REPO.length + 1).replaceAll('\\', '/')}:${index + 1} ${hit.rule}`),
    );
}

const PATH_RULES = ['home-path', 'drive-path-review'];

describe('published texts', () => {
  it('README, licence and notice files hold no personal data', () => {
    const texts = ['README.md', 'README.vi.md'].map((name) => join(REPO, name));
    for (const file of [...texts, ...ROOT_LICENSES, SKILL_LICENSE]) {
      expect(privateLines(file, [...PATH_RULES, 'email', 'secret'])).toEqual([]);
    }
    // upstream copyright lines of the notices hold their authors' addresses, as the licences require
    expect(privateLines(join(BUNDLE, 'THIRD-PARTY-NOTICES.txt'), [...PATH_RULES, 'secret'])).toEqual([]);
  });

  it('SKILL.md and the plugin manifests name no e-mail address of an author', () => {
    const files = [
      join(SKILLDIR, 'SKILL.md'),
      join(REPO, '.claude-plugin', 'plugin.json'),
      join(REPO, '.claude-plugin', 'marketplace.json'),
    ];
    for (const file of files) expect(read(file)).not.toMatch(/[\w.+-]+@[\w-]+\.[A-Za-z]{2,}/);
  });

  it('decision records hold no path of a drive or a home folder outside the placeholder forms', () => {
    const folder = join(REPO, 'docs', 'decisions');
    const records = readdirSync(folder).filter((name) => name.endsWith('.md'));
    expect(records.length).toBeGreaterThan(50);
    expect(records.flatMap((name) => privateLines(join(folder, name), PATH_RULES))).toEqual([]);
  });
});
