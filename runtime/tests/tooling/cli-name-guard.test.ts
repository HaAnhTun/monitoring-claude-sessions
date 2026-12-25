// The CLI-name guard (ADR 0105, design 07 section 12.3 and amendment A6): no string, template or JSX text of the sources spells
// a command as `mcs <command>`. A hint names the CLI through `CLI_NAME` of `@mcs/shared`. The TypeScript parser reads the
// files, so comments do not count.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { isBundle, readText, trackedFiles } from './tracked-files.ts';

/** The old command name, built at run time: the probes below must not be literals of it. */
const OLD = ['m', 'cs'].join('');

/** The old command name in front of a word, a placeholder, an option or the end of a literal that is concatenated. */
const OLD_COMMAND = /(^|[^@\w./\\-])mcs (?=[a-z<-]|$)/g;

/**
 * `createdBy` of `instance.json` is a file format that old and new versions read (`^mcs <version>` in its schema), not a
 * command (ADR 0105: an identifier keeps its name). Only the property with that exact shape is left out.
 */
const CREATED_BY = /^mcs (\d+\.\d+\.\d+[\w.-]*|<x>)$/;

export interface Allowed {
  readonly file: string;
  readonly token: string;
  /** The number of literals the file holds. */
  readonly max: number;
  readonly reason: string;
}

/** The text of a literal; a substitution of a template reads as a placeholder. */
function literalOf(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) return node.text;
  if (!ts.isTemplateExpression(node)) return null;
  return node.head.text + node.templateSpans.map((span) => `<x>${span.literal.text}`).join('');
}

function isCreatedBy(node: ts.Node, text: string): boolean {
  const parent = node.parent;
  return ts.isPropertyAssignment(parent) && parent.name.getText() === 'createdBy' && CREATED_BY.test(text);
}

/** The number of `mcs <command>` literals of one source file. */
export function hitsOf(path: string, source: string): number {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  let hits = 0;
  const visit = (node: ts.Node): void => {
    const text = literalOf(node);
    if (text !== null && !isCreatedBy(node, text)) hits += text.match(OLD_COMMAND)?.length ?? 0;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}

export function violations(
  files: readonly { readonly path: string; readonly text: string }[],
  allowed: readonly Allowed[],
): string[] {
  const found = new Map<string, number>();
  for (const { path, text } of files) {
    const hits = hitsOf(path, text);
    if (hits > 0) found.set(path, hits);
  }
  const problems: string[] = [];
  const listed = new Set<string>();
  for (const { file, max, reason } of allowed) {
    if (listed.has(file)) problems.push(`${file}: listed twice`);
    listed.add(file);
    if (reason.trim() === '') problems.push(`${file}: no reason`);
    const count = found.get(file) ?? 0;
    if (count > max) problems.push(`${file}: ${String(count)} literals, ${String(max)} allowed`);
    if (count < max) problems.push(`${file}: stale entry, the file holds ${String(count)} of ${String(max)}`);
  }
  for (const [file, count] of found) {
    if (!listed.has(file)) problems.push(`${file}: ${String(count)} literal(s) name the command ${OLD}`);
  }
  return problems.sort();
}

const row = (file: string, max: number, reason: string): Allowed => ({ file, token: `${OLD} `, max, reason });

const PROBE = 'the message of the synthetic hook probe payload, not a command';

export const ALLOWED: readonly Allowed[] = [
  row('runtime/packages/engine/src/hooks/installer/verify.ts', 1, PROBE),
  row('runtime/packages/engine/src/hooks/installer/verify.test.ts', 1, PROBE),
  row('runtime/packages/cli/test/hook.int.test.ts', 1, PROBE),
  row('runtime/packages/engine/src/folders/project-root.test.ts', 1, 'a test title about two folder names'),
  row(
    'runtime/packages/engine/src/workspace/adopt.test.ts',
    1,
    'the createdBy line of the expected instance.json text',
  ),
];

/** Every source under `runtime/`, the installer and the scripts of the skill; never the bundle. */
const inScope = (path: string): boolean =>
  /\.(?:[cm]?[jt]s|tsx|jsx)$/.test(path) && !isBundle(path) && /^(?:runtime\/|skills\/|install\.mjs$)/.test(path);

const scanned = () =>
  trackedFiles()
    .filter(inScope)
    .map((path) => ({ path, text: readText(path) ?? '' }));

/** The first two tests read every tracked source and one parses each: too slow for the default limit on a loaded machine. */
const SCAN_TIMEOUT = 60_000;

describe('the CLI-name guard (ADR 0105)', () => {
  it(
    'finds no literal that names the old command outside the allow-list and no stale entry in it',
    () => {
      expect(violations(scanned(), ALLOWED)).toEqual([]);
    },
    SCAN_TIMEOUT,
  );

  it('reads the sources of every package, the scripts and the installer', { timeout: SCAN_TIMEOUT }, () => {
    const paths = scanned().map((file) => file.path);
    expect(paths).toContain('install.mjs');
    for (const prefix of ['runtime/packages/cli/src/', 'runtime/packages/web/src/', 'runtime/scripts/']) {
      expect(paths.some((path) => path.startsWith(prefix))).toBe(true);
    }
  });

  it.each([
    [`const hint = 'run ${OLD} start';`, 1],
    [`const hint = \`${OLD} \${command} --task x\`;`, 1],
    [`const hint = 'run: ${OLD} <command>';`, 1],
    [`const hint = '${OLD} ' + command;`, 1],
    [`const hint = \`first ${OLD} stop, then ${OLD} --version\`;`, 2],
    [`const view = <p>run ${OLD} doctor</p>;`, 1],
  ])('flags %s', (source, hits) => {
    expect(hitsOf('probe.tsx', source)).toBe(hits);
  });

  it.each([
    `// run ${OLD} start`,
    `const schema = '${OLD}.cli/1';`,
    `const scope = '@${OLD} shared';`,
    `const file = 'node scripts/${OLD} status';`,
    `const folder = '%LOCALAPPDATA%\\\\${OLD} when unset';`,
    'const hint = `${CLI_NAME} start`;',
    `const alias = '${OLD}';`,
    `const meta = { createdBy: \`${OLD} \${version}\` };`,
    `const meta = { createdBy: '${OLD} 3.0.0' };`,
  ])('leaves %s alone', (source) => {
    expect(hitsOf('probe.ts', source)).toBe(0);
  });

  it('keeps the createdBy exemption to the file format', () => {
    expect(hitsOf('probe.ts', `const meta = { createdBy: 'run ${OLD} start' };`)).toBe(1);
    expect(hitsOf('probe.ts', `const meta = { hint: \`${OLD} \${version}\` };`)).toBe(1);
  });

  it('flags one literal too many and a stale entry', () => {
    const files = [{ path: 'a.ts', text: `f('${OLD} start', '${OLD} stop');` }];
    expect(violations(files, [row('a.ts', 1, 'kept'), row('gone.ts', 1, 'kept')])).toEqual([
      'a.ts: 2 literals, 1 allowed',
      'gone.ts: stale entry, the file holds 0 of 1',
    ]);
  });
});
