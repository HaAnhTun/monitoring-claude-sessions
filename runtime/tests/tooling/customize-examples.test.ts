// The example corpus of the skill (ADR 0130): what an agent copies from must be valid in this version. Every layout and op
// file is judged by the shared validator, the wireframes and the index equal the generator, the recipes have their five
// headings and their checks are real commands, and no file holds a path, a session or anything personal.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { CUSTOMIZE_BUDGETS, ExampleCatalogEntrySchema, renderExampleList, utf8ByteLength } from '@mcs/shared/customize';
import {
  BUILTIN_PANELS,
  applyOps,
  catalogueFromDefinitions,
  parseLayoutOp,
  parseLayoutText,
  renderWireframe,
  validateLayout,
  type Finding,
  type LayoutDocument,
  type LayoutOp,
} from '@mcs/shared/layout';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  FORBIDDEN_VERBS,
  commandProblems,
  commandSpans,
  commandTable,
  type CommandTable,
} from '../../packages/cli/test/support/command-lint.ts';
// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as generatorModule from '../../scripts/gen-customize.mjs';
// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as patternsModule from '../../scripts/private-patterns.mjs';

interface Generator {
  EXAMPLES_DIR: string;
  generateExamples(root?: string): Map<string, string>;
  compareFiles(files: Map<string, string>, root: string): string[];
}
const generator = generatorModule as unknown as Generator;
const { findPrivate } = patternsModule as unknown as { findPrivate: (text: string) => unknown[] };

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const EXAMPLES = join(REPO, generator.EXAMPLES_DIR);
const RECIPE_MAX_BYTES = 3_000;
const HEADINGS = ['What you see', 'How it behaves', 'Built from', 'Watch out', 'Done when'];
const REQUESTS = ['1', '2', '3', '4', '5', '6', '7'];

const read = (file: string): string => readFileSync(join(EXAMPLES, file), 'utf8');
const filesOf = (folder: string, suffix: string): string[] =>
  readdirSync(join(EXAMPLES, folder))
    .filter((name) => name.endsWith(suffix))
    .sort()
    .map((name) => `${folder}/${name}`);
const nameOf = (file: string): string => file.slice(file.indexOf('/') + 1, file.lastIndexOf('.'));

interface Entry {
  readonly id: string;
  readonly kind: string;
  readonly file: string;
  readonly title: string;
  readonly summary: string;
  readonly covers: string[];
  readonly base?: string;
  readonly bytes: number;
  readonly sha256: string;
}
const index = (): Entry[] => JSON.parse(read('index.json')) as Entry[];

const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
const serious = (findings: readonly Finding[]): Finding[] => findings.filter((one) => one.severity !== 'info');

function layout(name: string): LayoutDocument {
  const parsed = parseLayoutText(read(`layouts/${name}.json`));
  if (!parsed.ok) throw new Error(`${name}: ${JSON.stringify(parsed.findings)}`);
  return parsed.doc;
}

/** Every key and every string of a JSON value. */
function walk(value: unknown, keys: string[], texts: string[]): void {
  if (typeof value === 'string') texts.push(value);
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    keys.push(key);
    // the link of a data panel names the field that holds the session id: it is no session
    if (key === 'link' && JSON.stringify(child) === '{"session":"sessionId"}') continue;
    walk(child, keys, texts);
  }
}

let table: CommandTable;
beforeAll(async () => {
  table = await commandTable();
}, 60_000);

let root = '';
afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
  root = '';
});

describe('the layouts', () => {
  const layouts = filesOf('layouts', '.json').map(nameOf);

  it('are the six of the corpus, each with its wireframe', () => {
    expect(layouts).toEqual(['agents-board', 'dev', 'four-agents', 'monitor-only', 'pr-review', 'terminal-focus']);
    expect(filesOf('layouts', '.wireframe.txt')).toEqual(layouts.map((name) => `layouts/${name}.wireframe.txt`));
  });

  it.each(layouts)('%s validates with no error and no warning under its own name', (name) => {
    const doc = layout(name);
    expect(doc.id).toBe(name);
    expect(serious(validateLayout(doc, catalogue))).toEqual([]);
  });

  it.each(layouts)('%s has the wireframe of a 1440x900 window byte for byte', (name) => {
    const drawn = renderWireframe(layout(name), { viewport: { w: 1_440, h: 900 } });
    expect(read(`layouts/${name}.wireframe.txt`)).toBe(`${drawn.trimEnd()}\n`);
  });

  it('put four terminals in four agents, with a token panel that groups by nothing', () => {
    const doc = layout('four-agents');
    expect(Object.values(doc.panels).filter((panel) => panel.use === 'caw.terminal')).toHaveLength(4);
    expect(doc.panels['tokens']?.config).toEqual({ range: '24h' });
  });
});

describe('the op files', () => {
  const ops = filesOf('ops', '.json');

  it('are the five of the corpus', () => {
    expect(ops.map(nameOf)).toEqual([
      'add-agents-data-panel',
      'add-agents-panel',
      'larger-terminal-hide-panels',
      'move-tokens-right',
      'set-monitor-limit',
    ]);
  });

  it.each(ops)('%s applies to the layout the index names, with no error and no warning', (file) => {
    const entry = index().find((one) => one.file === file);
    const base = layout(entry?.base ?? 'the index names no base');
    const raw = JSON.parse(read(file)) as unknown[];
    const parsed = raw.map((value, i) => parseLayoutOp(value, i));
    const made: LayoutOp[] = parsed.flatMap((one) => (one.ok ? [one.value] : []));
    expect(made).toHaveLength(raw.length);
    const applied = applyOps(base, made, catalogue);
    if (!applied.ok) throw new Error(`${file}: ${JSON.stringify(applied.findings)}`);
    expect(serious(validateLayout(applied.doc, catalogue, { base }))).toEqual([]);
    expect(applied.doc).not.toEqual(base);
  });
});

describe('the invalid corpus', () => {
  it.each(filesOf('layouts-invalid', '.json'))('%s has exactly the findings it says it expects', (file) => {
    const raw = JSON.parse(read(file)) as { 'x-expects'?: string[] };
    const parsed = parseLayoutText(read(file));
    const findings = parsed.ok ? validateLayout(parsed.doc, catalogue) : parsed.findings;
    expect(raw['x-expects']?.length).toBeGreaterThan(0);
    expect([...new Set(serious(findings).map((one) => one.code))].sort()).toEqual([...(raw['x-expects'] ?? [])].sort());
  });

  it('is not listed for copying', () => {
    expect(index().filter((entry) => entry.file.startsWith('layouts-invalid/'))).toEqual([]);
  });
});

describe('the recipes', () => {
  const recipes = filesOf('recipes', '.md');

  it('are the six of the corpus', () => {
    expect(recipes.map(nameOf)).toEqual([
      'move-a-panel',
      'panel-from-data',
      'refused-requests',
      'resize-and-hide',
      'workspace-for-multiple-agents',
      'workspace-for-pr-review',
    ]);
  });

  it.each(recipes)('%s has the five headings in order and names an example that exists', (file) => {
    const text = read(file);
    expect([...text.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toEqual(HEADINGS);
    const named = [...text.matchAll(/`((?:layouts|ops)\/[a-z0-9-]+\.json)`/g)].map((match) => match[1] ?? '');
    expect(named.length).toBeGreaterThan(0);
    for (const one of named) expect(existsSync(join(EXAMPLES, one)), one).toBe(true);
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(RECIPE_MAX_BYTES);
  });

  it.each(recipes)('%s ends with checks that are real commands', (file) => {
    const done = read(file).split(/^## Done when$/m)[1] ?? '';
    const fences = [...done.matchAll(/^```[a-z]*\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');
    const lines = fences.join('').split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.startsWith('$CAW '), line).toBe(true);
      expect(
        commandSpans(line, '$CAW').flatMap((words) => commandProblems(table, words)),
        line,
      ).toEqual([]);
    }
    for (const placeholder of read(file).match(/<[A-Za-z_-]+>/g) ?? []) {
      expect(['<HASH>', '<PID>']).toContain(placeholder);
    }
  });
});

describe('the index', () => {
  const listed = [...filesOf('layouts', '.json'), ...filesOf('ops', '.json'), ...filesOf('recipes', '.md')];

  it('lists every layout, op file and recipe once, with its size and digest', () => {
    const entries = index();
    expect(entries.map((entry) => entry.file).sort()).toEqual([...listed].sort());
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
    for (const entry of entries) {
      const bytes = readFileSync(join(EXAMPLES, entry.file));
      expect(entry.id, entry.file).toBe(nameOf(entry.file));
      expect(entry.bytes, entry.file).toBe(bytes.length);
      expect(entry.sha256, entry.file).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(entry.title, entry.file).not.toBe('');
      for (const request of entry.covers) expect(REQUESTS).toContain(request);
    }
  });

  it('is what `customize catalog examples` reads, under the budget and with no row cut', () => {
    const entries = index().map(({ id, kind, covers, summary }) =>
      ExampleCatalogEntrySchema.parse({ id, kind, covers, summary }),
    );
    const text = renderExampleList(entries);
    expect(utf8ByteLength(text)).toBeLessThan(CUSTOMIZE_BUDGETS.examplesList);
    for (const { id, summary } of entries) expect(text, id).toContain(summary);
  });

  it('keeps every file under the print budget of an example', () => {
    const data = [...filesOf('layouts', '.json'), ...filesOf('layouts', '.txt'), ...filesOf('ops', '.json')];
    for (const file of [...data, ...filesOf('layouts-invalid', '.json')]) {
      expect(utf8ByteLength(read(file)), file).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.exampleOne);
    }
  });

  it('and the wireframes equal the generator, which notices an edited example', () => {
    const files = generator.generateExamples();
    expect(files.size).toBe(filesOf('layouts', '.json').length + 1);
    expect(generator.compareFiles(files, REPO)).toEqual([]);

    root = mkdtempSync(join(tmpdir(), 'mcs-examples-'));
    cpSync(EXAMPLES, join(root, generator.EXAMPLES_DIR), { recursive: true });
    const edited = join(root, generator.EXAMPLES_DIR, 'layouts', 'dev.json');
    writeFileSync(edited, readFileSync(edited, 'utf8').replace('"px": 220', '"px": 320'));
    const drift = generator.compareFiles(generator.generateExamples(root), root);
    expect(drift).toContain(`${generator.EXAMPLES_DIR}/index.json`);
    expect(drift).toContain(`${generator.EXAMPLES_DIR}/layouts/dev.wireframe.txt`);
  });
});

describe('what no example holds', () => {
  const all = readdirSync(EXAMPLES, { recursive: true, encoding: 'utf8' })
    .map((name) => name.replaceAll('\\', '/'))
    .filter((name) => /\.(?:json|md|txt)$/.test(name));

  it.each(all.filter((name) => name.endsWith('.json') && name !== 'index.json'))(
    '%s has no process, session or path',
    (file) => {
      const keys: string[] = [];
      const texts: string[] = [];
      walk(JSON.parse(read(file)), keys, texts);
      for (const key of keys) expect(['cwd', 'argv', 'env', 'command', 'session', 'path']).not.toContain(key);
      // a drive, a root, a home or a folder relative to here; `caw.layout/1` is none of these
      for (const text of texts) expect(text).not.toMatch(/\\|^(?:[A-Za-z]:|\/|~|\.\.?\/)/);
    },
  );

  it.each(all)('%s holds nothing personal and names no verb that applies or takes back', (file) => {
    const text = read(file);
    expect(findPrivate(text)).toEqual([]);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(text).not.toMatch(FORBIDDEN_VERBS);
    expect(text).not.toMatch(/`(?:apply|undo|reset)`|\$CAW [a-z ]*\b(?:apply|undo|reset)\b/);
  });
});
