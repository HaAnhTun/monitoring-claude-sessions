import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The boundary of the customization store (ADR 0121, invariant I1: a layout never starts or touches a process), read from
// the source text: nothing under `engine/src/customize/`, directly or through what it imports inside the engine, reaches
// the terminal service, the terminal addon or a socket library, and the store itself starts no process.
//
// Module names are assembled from parts: scripts/check-deps.mjs scans source text with a regex and must not take the text
// of a probe for a real import.

const ENGINE_SRC = fileURLToPath(new URL('../../packages/engine/src/', import.meta.url));
const CUSTOMIZE = join(ENGINE_SRC, 'customize');
const ADDON = ['@lydell', 'node-pty'].join('/');
const SOCKETS = ['w', 's'].join('');
const CHILD_PROCESS = ['node', 'child_process'].join(':');

const underEngine = (file: string): string => relative(ENGINE_SRC, file).replaceAll('\\', '/');

/** Every module a source names: imports, re-exports, `import()` and `require()`. */
function specifiersOf(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map((entry) => entry.fileName);
}

const sources = readdirSync(CUSTOMIZE, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  .map((name) => join(CUSTOMIZE, name));

/** The customize files and every engine file they reach through relative imports. */
function closure(entries: readonly string[]): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const queue = [...entries];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    const specifiers = specifiersOf(readFileSync(file, 'utf8'));
    seen.set(file, specifiers);
    for (const specifier of specifiers.filter((one) => one.startsWith('.'))) {
      const target = resolve(dirname(file), specifier);
      expect(existsSync(target), `${underEngine(file)} imports ${specifier}`).toBe(true);
      queue.push(target);
    }
  }
  return seen;
}

describe('the customization store stays away from processes', () => {
  const reached = closure(sources);

  it('reads the sources of the store', () => {
    expect(sources.map(underEngine)).toEqual(
      expect.arrayContaining(['customize/index.ts', 'customize/store.ts', 'customize/commit.ts', 'customize/fs.ts']),
    );
    expect(reached.size).toBeGreaterThan(sources.length);
    expect(specifiersOf(`export * from '../terminal/host.ts'; await import('${ADDON}');`)).toEqual([
      '../terminal/host.ts',
      ADDON,
    ]);
  });

  it('reaches no file of the terminal service', () => {
    expect([...reached.keys()].map(underEngine).filter((file) => file.startsWith('terminal/'))).toEqual([]);
  });

  it('reaches neither the terminal addon nor a socket library', () => {
    const banned = [...reached].flatMap(([file, specifiers]) =>
      specifiers
        .filter((one) => one === ADDON || one.startsWith(`${ADDON}-`) || one === SOCKETS || one.startsWith('@xterm/'))
        .map((one) => `${underEngine(file)}: ${one}`),
    );
    expect(banned).toEqual([]);
  });

  it('imports Node, the shared contracts and engine files only, and starts no process', () => {
    const outside = sources.flatMap((file) =>
      specifiersOf(readFileSync(file, 'utf8'))
        .filter((one) => !one.startsWith('.') && !/^@mcs\/shared(\/(layout|customize))?$/.test(one))
        .filter((one) => !one.startsWith('node:') || one === CHILD_PROCESS)
        .map((one) => `${underEngine(file)}: ${one}`),
    );
    expect(outside).toEqual([]);
  });
});
