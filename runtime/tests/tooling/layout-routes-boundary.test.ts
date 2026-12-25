import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The boundary of the layout routes (ADR 0123, invariant I1: a layout never starts or touches a process), read from the
// source text: the route module and what CAW-116 puts under `server/src/customize/` import no terminal module, and the route
// module reaches sessions through a read-only view of their names.

const SERVER_SRC = fileURLToPath(new URL('../../packages/server/src/', import.meta.url));
const ROUTES = join(SERVER_SRC, 'routes', 'layout.ts');
const CUSTOMIZE = join(SERVER_SRC, 'customize');

/** Every module a source names: imports, re-exports, `import()` and `require()`. */
function specifiersOf(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map((entry) => entry.fileName);
}

/** The identifiers of a source, without its comments and strings. */
function identifiersOf(source: string): Set<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) found.add(node.text);
    node.forEachChild(visit);
  };
  visit(ts.createSourceFile('probe.ts', source, ts.ScriptTarget.ESNext, true));
  return found;
}

describe('LAY-L2d: the layout routes stay away from processes', () => {
  const source = readFileSync(ROUTES, 'utf8');

  it('imports the store, the contracts and the route helpers only', () => {
    expect([...new Set(specifiersOf(source))].sort()).toEqual([
      '../errors.ts',
      '../route-adapter.ts',
      '@mcs/engine/customize',
      '@mcs/shared',
      '@mcs/shared/layout',
    ]);
  });

  it('names no terminal host and no call that acts on a process', () => {
    const banned = [
      'TerminalPorts',
      'TerminalSessionPort',
      'TerminalSessionsPort',
      'create',
      'kill',
      'resume',
      'write',
      'resize',
      'attach',
      'subscribe',
    ];
    const names = identifiersOf(source);
    expect(banned.filter((name) => names.has(name))).toEqual([]);
    expect(identifiersOf("host.kill('demo'); // create").has('kill')).toBe(true);
  });

  it('keeps the wiring folder of the store, when it is there, away from the terminal modules', () => {
    const files = existsSync(CUSTOMIZE)
      ? readdirSync(CUSTOMIZE, { recursive: true, encoding: 'utf8' }).filter(
          (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
        )
      : [];
    const reaching = files.flatMap((name) =>
      specifiersOf(readFileSync(join(CUSTOMIZE, name), 'utf8'))
        // a type of the terminal ports is what the adapter of the live names is built over; a value of them is not
        .filter((one) => /(^|\/)terminal(\/|\.ts$)/.test(one) && !one.endsWith('/ports.ts'))
        .map((one) => `${name}: ${one}`),
    );
    expect(reaching).toEqual([]);
  });
});
