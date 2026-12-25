// DP-11 (ADR 0131, 0132): the views of the data panel and the panel folder draw text that an agent wrote and text of a
// transcript. So none of their files has a way to build markup, to run code, to open a connection, to leave the page or to reach
// a terminal or the router. This test reads the sources. The words it looks for are built from parts, because the source audit
// of the web package reads test files too.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../..');
const slashes = (path: string): string => path.split(sep).join('/');

function filesOf(folder: string, pattern: RegExp): string[] {
  return readdirSync(resolve(SRC, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => slashes(`${entry.parentPath}${sep}${entry.name}`).slice(slashes(SRC).length + 1))
    .filter((path) => pattern.test(path) && !/\.test\.(ts|tsx)$/.test(path))
    .sort();
}

const FOLDERS = ['layout-host/data', 'panels-registry/data'];
const files = FOLDERS.flatMap((folder) => filesOf(folder, /\.(ts|tsx)$/));

const word = (...parts: readonly string[]): string => parts.join('');

const WORDS = [
  word('dangerously', 'SetInnerHTML'),
  word('inner', 'HTML'),
  word('outer', 'HTML'),
  word('insert', 'AdjacentHTML'),
  word('document', '.write'),
  word('new ', 'Function'),
  word('Web', 'Socket'),
  word('Event', 'Source'),
  word('XMLHttp', 'Request'),
  word('send', 'Beacon'),
  word('window', '.open'),
  word('location', '.'),
  word('href', '='),
  word('use', 'Terminal', 'Actions'),
];
const CALLS = [
  new RegExp(word('\\bev', 'al\\s*\\(')),
  new RegExp(word('\\bfet', 'ch\\s*\\(')),
  new RegExp(word('\\bimp', 'ort\\s*\\(')),
];
/** Modules of a terminal, of its emulator and of the router: the views take the `host` for every way out. */
const MODULES = [
  /(^|\/)terminal\//,
  new RegExp(word('ws-', 'client')),
  /^@xterm\//,
  /^react-router/,
  /(^|\/)app\/routes/,
];

/** Static imports and re-exports with a written specifier. */
function importsOf(path: string, source: string): string[] {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false).statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const from = statement.moduleSpecifier;
    return from !== undefined && ts.isStringLiteral(from) ? [from.text] : [];
  });
}

function offences(path: string, source: string): string[] {
  return [
    ...WORDS.filter((needle) => source.includes(needle)).map((needle) => `${path}: names ${needle}`),
    ...CALLS.filter((call) => call.test(source)).map((call) => `${path}: calls ${call.source}`),
    ...importsOf(path, source)
      .filter((from) => MODULES.some((module) => module.test(from)))
      .map((from) => `${path}: imports ${from}`),
  ];
}

describe('DP-11 the boundary of the data views', () => {
  it('reads the views and the panel (the test cannot pass by reading nothing)', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'layout-host/data/Cell.tsx',
        'layout-host/data/ListView.tsx',
        'layout-host/data/StatsView.tsx',
        'layout-host/data/TableView.tsx',
        'layout-host/data/Unavailable.tsx',
        'panels-registry/data/Panel.tsx',
      ]),
    );
  });

  it('builds no markup, runs no code, opens nothing and reaches no terminal or router', () => {
    expect(files.flatMap((path) => offences(path, readFileSync(resolve(SRC, path), 'utf8')))).toEqual([]);
  });

  it.each([
    `export const a = { ${word('dangerously', 'SetInnerHTML')}: { __html: 'x' } };`,
    `element.${word('inner', 'HTML')} = text;`,
    `export const run = ${word('ev', 'al')}('1');`,
    `export const make = ${word('new ', 'Function')}('return 1');`,
    `export const load = () => ${word('imp', 'ort')}('./x.ts');`,
    `export const read = () => ${word('fet', 'ch')}('/x');`,
    `export const link = '<a ${word('href', '=')}"x">';`,
    "import { ViewLink } from '../../terminal/seams.ts';",
    "import { Terminal } from '@xterm/xterm';",
    "import { useNavigate } from 'react-router';",
  ])('sees the offence in: %s', (source) => {
    expect(offences('probe.tsx', source)).not.toEqual([]);
  });
});
