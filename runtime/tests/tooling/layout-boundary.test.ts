import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The boundary of the `layout` and `customize` commands (ADR 0129, invariant I1: a layout never starts or touches a process),
// read from the source text: nothing they import, directly or through the CLI, reaches a terminal command, the terminal
// addon or a socket library, they take no terminal or agent-control operation of the engine, and none changes what is
// applied. The four codes of the commands are part of the closed CLI catalogue and of its schema.
//
// Module names are assembled from parts: scripts/check-deps.mjs scans source text with a regex and must not take the text
// of a probe for a real import.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CLI_SRC = join(ROOT, 'runtime', 'packages', 'cli', 'src');
const ADDON = ['@lydell', 'node-pty'].join('/');
const SOCKETS = ['w', 's'].join('');
const CHILD_PROCESS = ['child', 'process'].join('_');

const underCli = (file: string): string => relative(CLI_SRC, file).replaceAll('\\', '/');

const tsFiles = (dir: string): string[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => join(dir, name));

const ENTRIES = [
  ...tsFiles(join(CLI_SRC, 'layout')),
  ...tsFiles(join(CLI_SRC, 'commands', 'layout')),
  ...tsFiles(join(CLI_SRC, 'customize')),
  ...tsFiles(join(CLI_SRC, 'commands')).filter((file) => /[\\/]customize[^\\/]*\.ts$/.test(file)),
];

interface Imported {
  readonly from: string;
  /** `import type` or `export type`: erased, it loads nothing. */
  readonly typeOnly: boolean;
  /** The names taken, or `*` for a namespace, a default or a dynamic import. */
  readonly names: readonly string[];
}

function importsOf(file: string, source = readFileSync(file, 'utf8')): Imported[] {
  const found: Imported[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const elements = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : [];
      const whole = clause?.name !== undefined || (bindings !== undefined && ts.isNamespaceImport(bindings));
      const values = elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text);
      found.push({
        from: node.moduleSpecifier.text,
        typeOnly:
          clause?.phaseModifier === ts.SyntaxKind.TypeKeyword || (!whole && elements.length > 0 && values.length === 0),
        names: whole ? ['*'] : values,
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      const from = (node.moduleSpecifier as ts.StringLiteral).text;
      found.push({ from, typeOnly: node.isTypeOnly, names: ['*'] });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      if (argument !== undefined && ts.isStringLiteral(argument)) {
        found.push({ from: argument.text, typeOnly: false, names: ['*'] });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}

/** The entries and every CLI file they load through relative imports. */
function closure(entries: readonly string[]): Map<string, Imported[]> {
  const seen = new Map<string, Imported[]>();
  const queue = [...entries];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    const imports = importsOf(file);
    seen.set(file, imports);
    for (const { from, typeOnly } of imports) {
      if (typeOnly || !from.startsWith('.')) continue;
      const target = resolve(dirname(file), from);
      expect(existsSync(target), `${underCli(file)} imports ${from}`).toBe(true);
      queue.push(target);
    }
  }
  return seen;
}

const reached = closure(ENTRIES);
const loaded = [...reached].flatMap(([file, imports]) =>
  imports.filter((one) => !one.typeOnly).map((one) => ({ file: underCli(file), ...one })),
);

describe('the layout and customize commands stay away from terminals', () => {
  it('reads the sources of the commands', () => {
    expect(ENTRIES.map(underCli)).toEqual(
      expect.arrayContaining(['layout/real-ops.ts', 'commands/layout/show.ts', 'commands/customize-schema.ts']),
    );
    const probe = importsOf('probe.ts', `import { a, type B } from './x.ts'; import type { C } from './y.ts';`);
    expect(probe).toEqual([
      { from: './x.ts', typeOnly: false, names: ['a'] },
      { from: './y.ts', typeOnly: true, names: ['C'] },
    ]);
  });

  it('loads no terminal command, no hook and not the registry', () => {
    const banned = [...reached.keys()]
      .map(underCli)
      .filter((file) => /^commands\/term|^commands\/hooks\/|^hook|^main\.ts$|^mcp\//.test(file));
    expect(banned).toEqual([]);
  });

  it('loads no terminal addon, socket library, child process or test seam of the engine', () => {
    const banned = loaded
      .filter(
        ({ from }) =>
          from === ADDON ||
          from.startsWith(`${ADDON}-`) ||
          from === SOCKETS ||
          from.includes(CHILD_PROCESS) ||
          from === '@mcs/engine/testing',
      )
      .map(({ file, from }) => `${file}: ${from}`);
    expect(banned).toEqual([]);
  });

  it('takes no terminal or agent-control operation of the engine, and never the whole engine', () => {
    const banned = loaded
      .filter(({ from }) => from.startsWith('@mcs/engine'))
      .flatMap(({ file, names }) =>
        names
          .filter((name) => name === '*' || /terminal|pty|opsterm|^term/i.test(name))
          .map((name) => `${file}: ${name}`),
      );
    expect(banned).toEqual([]);
  });

  it('calls no operation of the store that changes what is applied', () => {
    const changing = /\.(applyOps|applyProposal|rejectProposal|switchTo|undo|reset|updateSettings|postReport)\b/;
    const banned = [...reached.keys()].filter((file) => changing.test(readFileSync(file, 'utf8'))).map(underCli);
    expect(banned).toEqual([]);
  });
});

describe('the four codes of the layout commands', () => {
  const codes = ['LAYOUT_INVALID', 'LAYOUT_NOT_FOUND', 'PROPOSAL_NOT_FOUND', 'PROPOSAL_STALE'];

  it('are in the closed CLI catalogue and in the schema of the envelope', () => {
    const errors = readFileSync(join(ROOT, 'runtime', 'packages', 'shared', 'src', 'errors.ts'), 'utf8');
    const schema = readFileSync(join(ROOT, 'schemas', 'cli-envelope.v1.schema.json'), 'utf8');
    for (const code of codes) {
      expect(errors, code).toContain(`'${code}'`);
      expect(schema, code).toContain(`"${code}"`);
    }
  });
});
