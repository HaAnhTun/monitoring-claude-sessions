// DP-09: the data layer and the source catalogue it reads are for the lazy chunk of the data panel only. This test reads the
// sources: a static import of this folder from anywhere else would put it into the chunk of that module.
import { readdirSync, readFileSync } from 'node:fs';
import { posix, resolve, sep } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../..')
  .split(sep)
  .join('/');
const HERE = 'layout-host/data/';
/** The panel folder of the data panel: everything but the two files the registry reads at once is lazy. */
const LAZY = /^panels-registry\/data\/(?!definition\.ts$|i18n\.ts$)/;

const sources = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) =>
    `${entry.parentPath}${sep}${entry.name}`
      .split(sep)
      .join('/')
      .slice(SRC.length + 1),
  )
  .filter((path) => /\.(ts|tsx)$/.test(path) && !/\.test\.(ts|tsx)$/.test(path) && !path.startsWith('test/'));

/** The modules a file loads at once: static imports and re-exports that are more than types. */
function staticImports(path: string): string[] {
  const file = ts.createSourceFile(path, readFileSync(`${SRC}/${path}`, 'utf8'), ts.ScriptTarget.Latest, false);
  return file.statements.flatMap((statement) => {
    const loads =
      (ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) ||
      (ts.isExportDeclaration(statement) && !statement.isTypeOnly);
    if (!loads) return [];
    const from = statement.moduleSpecifier;
    return from !== undefined && ts.isStringLiteral(from) ? [from.text] : [];
  });
}

const intoHere = (path: string, specifier: string): boolean =>
  specifier.startsWith('.') && posix.join(posix.dirname(path), specifier).startsWith(HERE);

describe('the data layer stays out of the eager chunks', () => {
  it('DP-09 sees the sources of the data layer', () => {
    expect(sources.filter((path) => path.startsWith(HERE)).length).toBeGreaterThanOrEqual(8);
    expect(intoHere('layout-host/InstanceFrame.tsx', './data/view-model.ts')).toBe(true);
  });

  it('DP-09 only the lazy panel imports this folder', () => {
    const importers = sources.filter(
      (path) => !path.startsWith(HERE) && !LAZY.test(path) && staticImports(path).some((from) => intoHere(path, from)),
    );
    expect(importers).toEqual([]);
  });

  it('DP-09 only this folder reads the source tables in the web app', () => {
    const readers = sources.filter(
      (path) => !path.startsWith(HERE) && /\bDATA_SOURCES\b/.test(readFileSync(`${SRC}/${path}`, 'utf8')),
    );
    expect(readers).toEqual([]);
  });
});
