// The generator of the customization texts (ADR 0128). The guide and the home `AGENTS.md` are hand-written templates under
// `docs/customization/`; this script turns them into the committed `templates.generated.ts` of `@mcs/shared/customize`
// (the bundle holds no file of `docs/`) and into the rendered goldens under `docs/customization/rendered/`, which show a
// change of the printed text as a diff of plain text.
// The example corpus of the skill (ADR 0130) is hand-written; this script adds what is computed from it: the wireframe of
// each example layout and `examples/index.json`, from the table below.
// Usage:  node scripts/gen-customize.mjs [--check] [--root <repository root>]
//   (none)     write the files (`npm run customize`)
//   --check    compare byte for byte, write nothing, exit 1 on drift (`npm run customize:check`)
//   --root     the folder that holds `docs/` and `runtime/` (default: this repository; tests use a copy)
// Exit codes: 0 done / identical, 1 drift or a template that does not render, 2 usage.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { format, resolveConfig } from 'prettier';

// The source modules, never the barrel of `@mcs/shared/customize`: the barrel imports the file that this script writes, and
// the script must run when that file is missing or broken (a merge conflict). It needs no build for the same reason.
import { renderGuideFrom } from '../packages/shared/src/customize/guide.ts';
import { homeDocsFrom } from '../packages/shared/src/customize/home-docs.ts';
import { parseLayoutText } from '../packages/shared/src/layout/parse.ts';
import { renderWireframe } from '../packages/shared/src/layout/wireframe.ts';
import { CLI_NAME } from '../packages/shared/src/product.ts';
import { RUNTIME_ROOT } from './lib.mjs';

/** The goldens name no release: a version bump does not change them. */
export const GOLDEN_RUNTIME = '0.0.0';
export const GENERATED_FILE = 'runtime/packages/shared/src/customize/templates.generated.ts';
export const GUIDE_TEMPLATE_FILE = 'docs/customization/guide.md';
/** The section about data panels is a file of its own and part of the same template. */
export const DATA_TEMPLATE_FILE = 'docs/customization/data-panels.md';
export const HOME_TEMPLATE_FILE = 'docs/customization/home-agents.md';
export const GUIDE_GOLDEN = 'docs/customization/rendered/guide.txt';
export const DATA_GOLDEN = 'docs/customization/rendered/guide-data.txt';
// `.txt` like the guide: a golden of printed bytes is not a document of the repository
export const HOME_GOLDEN = 'docs/customization/rendered/home-AGENTS.txt';
export const EXAMPLES_DIR = 'skills/monitoring-claude-sessions/examples';

/** The window of the wireframe beside each example layout. */
const EXAMPLE_VIEWPORT = { w: 1_440, h: 900 };

/**
 * What `customize catalog examples` lists, in this order. `covers` names the requests of the design brief that an example
 * answers; `base` is the example layout an op file applies to.
 */
const EXAMPLES = [
  ['dev', 'layout', 'Development', 'Projects and terminal, token charts below', []],
  ['pr-review', 'layout', 'Pull request review', 'Compact review: projects, terminal, activity', ['3']],
  ['four-agents', 'layout', 'Four agents', 'Four terminals in two tab groups, sessions, tokens', ['6']],
  ['terminal-focus', 'layout', 'Terminal focus', 'Large terminal, other panels parked', ['5']],
  ['monitor-only', 'layout', 'Monitor only', 'Sessions, activity and errors, no terminal', ['1']],
  ['agents-board', 'layout', 'Agents board', 'A table of the active agents below the terminal', ['1']],
  ['move-tokens-right', 'ops', 'Move the token panel', 'Token panel right of the terminal (on dev)', ['2'], 'dev'],
  ['larger-terminal-hide-panels', 'ops', 'Larger terminal', 'Hide tokens, narrow the projects (on dev)', ['5'], 'dev'],
  ['set-monitor-limit', 'ops', 'Monitor rows', 'Show 20 sessions (on monitor-only)', [], 'monitor-only'],
  ['add-agents-panel', 'ops', 'Add the session table', 'Sessions and their states (on dev)', ['1'], 'dev'],
  ['add-agents-data-panel', 'ops', 'Add the agents table', 'Active agents in a data panel (on dev)', ['1'], 'dev'],
  ['move-a-panel', 'recipe', 'Move a panel', 'Where a panel can go and when it does not fit', ['2']],
  ['resize-and-hide', 'recipe', 'Resize and hide', 'More room for the terminal', ['5']],
  ['workspace-for-pr-review', 'recipe', 'Review workspace', 'A compact layout for pull requests', ['3']],
  ['workspace-for-multiple-agents', 'recipe', 'Agents workspace', 'Several terminals in one layout', ['6']],
  ['refused-requests', 'recipe', 'Refused requests', 'Git panel and themes: what to say', ['4', '7']],
  ['panel-from-data', 'recipe', 'Panel from data', 'A table of the active agents (a data panel)', ['1']],
];
const EXAMPLE_FILES = {
  layout: (id) => `layouts/${id}.json`,
  ops: (id) => `ops/${id}.json`,
  recipe: (id) => `recipes/${id}.md`,
};

const HEADER = '// Generated by runtime/scripts/gen-customize.mjs (npm run customize); generated; do not edit.';
const USAGE = 'usage: node scripts/gen-customize.mjs [--check] [--root <repository root>]';

/** The lines of a template without its final line feed; a checkout with CRLF reads the same. */
function templateLines(root, file) {
  const text = readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n');
  return text.replace(/\n+$/, '').split('\n');
}

/** The computed files of the example corpus; none when `root` has no corpus (a copy that tests the templates only). */
export function generateExamples(root = resolve(RUNTIME_ROOT, '..')) {
  const files = new Map();
  if (!existsSync(join(root, EXAMPLES_DIR))) return files;
  const index = EXAMPLES.map(([id, kind, title, summary, covers, base]) => {
    const file = EXAMPLE_FILES[kind](id);
    const text = readFileSync(join(root, EXAMPLES_DIR, file), 'utf8').replaceAll('\r\n', '\n');
    if (kind === 'layout') {
      const parsed = parseLayoutText(text);
      if (!parsed.ok) throw new Error(`${EXAMPLES_DIR}/${file} is not a layout`);
      const drawn = renderWireframe(parsed.doc, { viewport: EXAMPLE_VIEWPORT });
      files.set(`${EXAMPLES_DIR}/layouts/${id}.wireframe.txt`, `${drawn.trimEnd()}\n`);
    }
    const bytes = Buffer.byteLength(text, 'utf8');
    const sha256 = createHash('sha256').update(text).digest('hex');
    return { id, kind, file, title, summary, covers, ...(base === undefined ? {} : { base }), bytes, sha256 };
  });
  files.set(`${EXAMPLES_DIR}/index.json`, `${JSON.stringify(index, null, 2)}\n`);
  return files;
}

/** The files generated from the templates, as a map of path (below the repository root) to text. */
export async function generate(root = resolve(RUNTIME_ROOT, '..')) {
  const guide = [...templateLines(root, GUIDE_TEMPLATE_FILE), ...templateLines(root, DATA_TEMPLATE_FILE)];
  const home = templateLines(root, HOME_TEMPLATE_FILE);
  const source = [
    HEADER,
    `export const GUIDE_TEMPLATE: readonly string[] = ${JSON.stringify(guide)};`,
    '',
    `export const HOME_AGENTS_TEMPLATE: readonly string[] = ${JSON.stringify(home)};`,
    '',
  ].join('\n');
  // the repository's configuration, resolved for the committed path, so a run on a copy formats the same
  const committed = join(RUNTIME_ROOT, '..', GENERATED_FILE);
  const options = await resolveConfig(committed);
  const context = { cli: CLI_NAME, runtime: GOLDEN_RUNTIME };
  return new Map([
    [GENERATED_FILE, await format(source, { ...options, filepath: committed })],
    [GUIDE_GOLDEN, renderGuideFrom(guide, context)],
    [DATA_GOLDEN, renderGuideFrom(guide, context, 'data')],
    [HOME_GOLDEN, homeDocsFrom(home, context)['AGENTS.md']],
  ]);
}

/** The paths that differ from the files under `root`. */
export function compareFiles(files, root) {
  return [...files]
    .filter(([file, text]) => {
      const path = join(root, file);
      return !existsSync(path) || readFileSync(path, 'utf8') !== text;
    })
    .map(([file]) => file);
}

export function writeFiles(files, root) {
  for (const [file, text] of files) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

function parseArgs(argv) {
  const args = { check: false, root: resolve(RUNTIME_ROOT, '..') };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check') args.check = true;
    else if (argv[i] === '--root' && argv[i + 1] !== undefined) {
      i += 1;
      args.root = resolve(argv[i]);
    } else return null;
  }
  return args;
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args === null) {
    console.error(USAGE);
    return 2;
  }
  let files;
  try {
    files = new Map([...(await generate(args.root)), ...generateExamples(args.root)]);
  } catch (error) {
    console.error(`customize: ${error.message}`);
    return 1;
  }
  if (!args.check) {
    writeFiles(files, args.root);
    console.log(`customize: wrote ${[...files.keys()].join(', ')}`);
    return 0;
  }
  const drift = compareFiles(files, args.root);
  if (drift.length === 0) return 0;
  console.error(`customize: out of date (run npm run customize): ${drift.join(', ')}`);
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
