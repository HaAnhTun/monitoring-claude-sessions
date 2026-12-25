// LH-06 (ADR 0124, review F-15): outside `terminal/` and `projects/` a panel folder has no way to write, to act on a
// terminal, to start a session flow or to open a connection of its own. ESLint says the same for imports; this test reads the
// sources, so a disable comment does not get past it. The words it looks for are built from parts, because the source audit
// of the web package reads test files too.
import { readdirSync, readFileSync } from 'node:fs';
import { posix, resolve, sep } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '..');
/** The two panels that are the session flows and the terminal themselves. */
const SESSION_PANELS = ['terminal', 'projects'];

const TERMINAL_MODULES = [
  'useTerminalActions',
  'ws-client',
  'events-client',
  'useTerminalConnection',
  'TerminalView',
  'TerminalPane',
  // they hand out the socket factory and the events stream
  'seams',
  'useTerminalEvents',
];
const WRITE_MODULES = [
  'api-client',
  'access-flow',
  'useAuth',
  'useControlActions',
  'useRestorable',
  'useLayoutOps',
  'useLayoutMutations',
  'useSlotBindings',
  'useReportPoster',
  'stream-client',
  // the app chrome that writes or opens a connection
  'AgentControlDrawer',
  'UserMenu',
  'TopBar',
  'AppShell',
  'AccessGate',
  'AppProviders',
];
const WORDS = [
  ['use', 'Workspace', 'Session'],
  ['Workspace', 'Session', 'Context'],
  ['Web', 'Socket'],
  ['Event', 'Source'],
  ['XMLHttp', 'Request'],
  ['send', 'Beacon'],
  ['use', 'Mutation'],
  // the three ways to the API client of `data/hooks/useInstance.ts`
  ['use', 'Api'],
  ['use', 'Data', 'Env'],
  ['Api', 'Context'],
].map((parts) => parts.join(''));
const FETCH_CALL = new RegExp(['\\bfet', 'ch\\s*\\('].join(''));
/** A call of the write method of the API client, with or without a type argument. */
const POST_CALL = new RegExp(['\\.po', 'st\\s*[(<]'].join(''));

/** The provider that opens the stream, by name: the read hooks of the module of the same name stay allowed. */
const STREAM_PROVIDER = /\bStreamProvider\b(?!\.tsx)/;

const slashes = (path: string): string => path.split(sep).join('/');

function sources(folder: string): string[] {
  return readdirSync(resolve(SRC, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => slashes(`${entry.parentPath}${sep}${entry.name}`).slice(slashes(SRC).length + 1))
    .filter((path) => /\.(ts|tsx)$/.test(path) && !/\.test\.(ts|tsx)$/.test(path))
    .sort();
}

interface Import {
  readonly from: string;
  readonly typeOnly: boolean;
}

/** Static imports, re-exports and `import()` with a written specifier. */
function importsOf(source: string): Import[] {
  const found: Import[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
      found.push({ from: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push({ from: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [first] = node.arguments;
      found.push({ from: first && ts.isStringLiteral(first) ? first.text : '<computed>', typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('probe.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return found;
}

const moduleName = (from: string): string => posix.basename(from).replace(/\.(ts|tsx)$/, '');

/** What a panel file may not do, one line per offence. */
function offences(path: string, source: string): string[] {
  const out: string[] = [];
  const own = path.split('/')[1] ?? '';
  for (const { from } of importsOf(source)) {
    const name = moduleName(from);
    if (TERMINAL_MODULES.includes(name) || WRITE_MODULES.includes(name) || /(^|\/)pages\/workspace\//.test(from)) {
      out.push(`${path}: imports ${from}`);
    }
    if (from === '<computed>') out.push(`${path}: computed import`);
    if (!from.startsWith('.')) continue;
    // a panel folder never imports another panel folder
    const target = posix.join(posix.dirname(path), from);
    const [top, folder, file] = target.split('/');
    if (top === 'panels-registry' && folder !== own && folder !== 'types.ts' && file !== undefined) {
      out.push(`${path}: imports the panel folder ${folder ?? ''}`);
    }
  }
  for (const word of WORDS) {
    if (source.includes(word)) out.push(`${path}: names ${word}`);
  }
  if (FETCH_CALL.test(source)) out.push(`${path}: calls the network`);
  if (POST_CALL.test(source)) out.push(`${path}: calls a write route`);
  if (STREAM_PROVIDER.test(source)) out.push(`${path}: names the stream provider`);
  return out;
}

const panelFiles = sources('panels-registry').filter((path) => {
  const parts = path.split('/');
  return parts.length > 2 && !SESSION_PANELS.includes(parts[1] ?? '');
});

describe('the boundary of a panel folder', () => {
  it('reads the template (the test cannot pass by reading nothing)', () => {
    expect(panelFiles).toContain('panels-registry/_template/Panel.tsx');
    expect(panelFiles).toContain('panels-registry/_template/definition.ts');
  });

  it('has no write, terminal action, session flow or network access', () => {
    expect(panelFiles.flatMap((path) => offences(path, readFileSync(resolve(SRC, path), 'utf8')))).toEqual([]);
  });

  it.each([
    "import { useTerminalActions } from '../../data/hooks/useTerminalActions.ts';",
    "import { createApiClient } from '../../data/api-client.ts';",
    "export { TerminalPane } from '../../pages/workspace/TerminalPane.tsx';",
    "export const load = () => import('../../terminal/ws-client.ts');",
    "import { useTerminalSeams } from '../../terminal/seams.ts';",
    "import { useTerminalEvents } from '../../terminal/useTerminalEvents.ts';",
    "import { createStreamClient } from '../../stream/stream-client.ts';",
    "export const load = () => import('../../shell/AgentControlDrawer.tsx');",
    "import { UserMenu } from '../../shell/UserMenu.tsx';",
    "import { TopBar } from '../../shell/TopBar.tsx';",
    "import { AppShell } from '../../shell/AppShell.tsx';",
    "import { AccessGate } from '../../shell/AccessGate.tsx';",
    "import { AppProviders } from '../../app/AppProviders.tsx';",
    "import { StreamProvider } from '../../stream/StreamProvider.tsx';",
    'export const load = (name: string) => import(name);',
    "import { WorkspaceSidebar } from '../../pages/workspace/WorkspaceSidebar.tsx';",
    "import Other from '../monitor/Panel.tsx';",
    `export const hook = ${WORDS[0] ?? ''};`,
    `export const socket = new ${WORDS[2] ?? ''}('x');`,
    `export const answer = globalThis.${['fet', 'ch'].join('')}('x');`,
    `import { ${['use', 'Api'].join('')} } from '../../data/hooks/useInstance.ts';`,
    `import { ${['use', 'Data', 'Env'].join('')} } from '../../data/hooks/useInstance.ts';`,
    `import { ${['Api', 'Context'].join('')} } from '../../data/hooks/useInstance.ts';`,
    `export const pause = () => client.${['po', 'st'].join('')}('controlPause', '/x', {}, schema);`,
    `export const resume = () => env.api.${['po', 'st'].join('')}<Answer>('controlResume', '/x', {}, schema);`,
  ])('sees the offence in: %s', (source) => {
    expect(offences('panels-registry/probe/Panel.tsx', source)).not.toEqual([]);
  });

  it('allows the own folder, the types, the host and the shared components', () => {
    const source = [
      "import type { PanelProps } from '../types.ts';",
      "import { messages } from './i18n.ts';",
      "import { useScopedT } from '../../layout-host/scoped-i18n.ts';",
      "import { Button } from '../../components/Button.tsx';",
      "import { useStreamSnapshot } from '../../stream/StreamProvider.tsx';",
    ].join('\n');
    expect(offences('panels-registry/probe/Panel.tsx', source)).toEqual([]);
  });

  it('lets a definition.ts import at run time only its sibling i18n.ts, which imports nothing at run time', () => {
    const all = sources('panels-registry').filter((path) => /\/(definition|i18n)\.ts$/.test(path));
    expect(all).toContain('panels-registry/_template/definition.ts');
    for (const path of all) {
      const runtime = importsOf(readFileSync(resolve(SRC, path), 'utf8')).filter((entry) => !entry.typeOnly);
      const allowed = path.endsWith('/definition.ts') ? ['./i18n.ts'] : [];
      expect(
        runtime.map((entry) => entry.from).filter((from) => !allowed.includes(from)),
        path,
      ).toEqual([]);
    }
  });
});

describe('the host', () => {
  // the host folder and the files of the registry itself, which belong to no panel folder
  const hostFiles = [
    ...sources('layout-host'),
    ...sources('panels-registry').filter((path) => path.split('/').length === 2),
  ];

  it('has no terminal action import', () => {
    const offenders = hostFiles.flatMap((path) =>
      importsOf(readFileSync(resolve(SRC, path), 'utf8'))
        .filter((entry) => TERMINAL_MODULES.includes(moduleName(entry.from)))
        .map((entry) => `${path}: imports ${entry.from}`),
    );
    expect(hostFiles).toEqual(
      expect.arrayContaining(['layout-host/constants.ts', 'panels-registry/registry.ts', 'panels-registry/types.ts']),
    );
    expect(offenders).toEqual([]);
  });

  it('writes each number of the design once, in constants.ts', () => {
    const text = sources('layout-host')
      .map((path) => readFileSync(resolve(SRC, path), 'utf8'))
      .join('\n');
    for (const number of [/\b30_?000\b/g, /\b2_?000\b/g]) {
      expect(text.match(number) ?? [], String(number)).toHaveLength(1);
    }
  });
});
