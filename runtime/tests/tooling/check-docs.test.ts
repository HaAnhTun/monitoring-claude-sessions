// The documents gate (`scripts/check-docs.mjs`, ADR 0049 and 0075): required documents, links, anchors and paths, headings of
// the technical documents, generated blocks, images, the Vietnamese README, install commands and GitHub addresses. Everything
// runs on throw-away trees; Vietnamese letters are built from code points.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const RUNTIME = join(import.meta.dirname, '..', '..');
const SCRIPT = join(RUNTIME, 'scripts', 'check-docs.mjs');
const SKILL = 'skills/session-skill';
const SLUG = ['some-owner', 'agent-workspace'].join('/');

const vi = (code: number): string => String.fromCodePoint(code);
/** A Vietnamese phrase: every word that needs tone marks has them. */
const VI_TEXT = `C${vi(0x00f4)}ng c${vi(0x1ee5)} ${vi(0x0111)}${vi(0x1ecd)}c, kh${vi(0x00f4)}ng ghi.`;

const TECHNICAL = [
  'architecture',
  'data-model',
  'configuration',
  'hooks',
  'api',
  'cli',
  'operations',
  'mcp',
  'instance-isolation',
  'ui-guide',
  'development',
  'testing',
];
const GUIDES = ['install', 'quickstart', 'troubleshooting', 'adr-index'];

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mcs-check-docs-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(rel: string, content: string | Buffer): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

function technical(name: string): string {
  return [
    `# ${name}`,
    '',
    `The ${name} of the monitor.`,
    '',
    'Applies to: 4.x',
    '',
    'Read next: [install](install.md)',
    '',
    '## Body',
    '',
    'Text.',
    '',
    '## Invariants',
    '',
    '- one (`runtime/a.test.ts`)',
    '',
    '## Safe to change independently',
    '',
    'Words.',
    '',
    '## Change together',
    '',
    'Words.',
    '',
  ].join('\n');
}

function manifest(): void {
  put(`${SKILL}/.claude-plugin/plugin.json`, JSON.stringify({ repository: `https://github.com/${SLUG}` }));
  put(`${SKILL}/SKILL.md`, '---\nname: session-skill\n---\n\n# Skill\n');
}

/** The whole V4 set, valid. */
function fullSet(): void {
  manifest();
  put('runtime/a.test.ts', '');
  put('README.md', `# Monitor\n\n## Install\n\n\`\`\`text\n/plugin marketplace add ${SLUG}\n\`\`\`\n\n## Use\n`);
  put('README.vi.md', `# Monitor\n\n## ${VI_TEXT}\n\n${VI_TEXT}\n\n## ${VI_TEXT}\n`);
  for (const name of ['CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'LICENSE.txt']) put(name, `# ${name}\n`);
  for (const name of TECHNICAL) put(`docs/${name}.md`, technical(name));
  for (const name of GUIDES) put(`docs/${name}.md`, `# ${name}\n`);
  put('docs/api/reference.md', '# Reference\n');
  put('docs/decisions/0001-first.md', '# 0001 First\n');
  put('docs/images/overview.png', Buffer.alloc(100));
  put(`${SKILL}/reference/commands.md`, '# Commands\n');
  put(`${SKILL}/LICENSE.txt`, 'licence\n');
  put(`${SKILL}/bundle/THIRD-PARTY-NOTICES.txt`, 'notices\n');
}

interface Problem {
  rule: string;
  path: string;
  line: number;
  message: string;
}

function check(args: readonly string[] = []): { status: number | null; problems: Problem[]; stdout: string } {
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root, '--json', ...args], { encoding: 'utf8' });
  const report = JSON.parse(result.stdout) as { problems: Problem[] };
  return { status: result.status, problems: report.problems, stdout: result.stdout };
}

const rows = (problems: readonly Problem[]): string[] => problems.map((p) => `${p.rule} ${p.path}:${p.line}`);

describe('check-docs: the document set', () => {
  it('checks what exists by default, and --final requires the whole V4 set', () => {
    manifest();
    expect(check().problems).toEqual([]);
    expect(check().status).toBe(0);

    const final = check(['--final']);
    expect(final.status).toBe(1);
    const missing = final.problems.filter((p) => p.rule === 'required').map((p) => p.path);
    expect(missing).toEqual(
      expect.arrayContaining([
        'README.md',
        'README.vi.md',
        'SECURITY.md',
        'LICENSE.txt',
        'docs/data-model.md',
        'docs/adr-index.md',
        'docs/decisions',
        'docs/images',
        'docs/api/reference.md',
        `${SKILL}/reference`,
        `${SKILL}/LICENSE.txt`,
        `${SKILL}/bundle/THIRD-PARTY-NOTICES.txt`,
      ]),
    );
  });

  it('passes the whole set, also with --final', () => {
    fullSet();
    expect(check().problems).toEqual([]);
    const final = check(['--final']);
    expect(final.problems).toEqual([]);
    expect(final.status).toBe(0);
  });
});

describe('check-docs: links and paths', () => {
  it('resolves relative links and anchors', () => {
    put('docs/other.md', '# Other\n\n## Two words, `code` and (more)\n\n## Again\n\n## Again\n\n<a id="here"></a>\n');
    put(
      'docs/a.md',
      [
        '# A',
        '',
        '[ok](other.md) [anchor](other.md#two-words-code-and-more) [second](other.md#again-1) [id](other.md#here)',
        '[self](#a) [web](https://example.com/x.md) [mail](mailto:someone) [dir](decisions/) [up](../docs/other.md)',
        '`[in code](gone.md)`',
        '```',
        '[fenced](gone.md)',
        '```',
      ].join('\n'),
    );
    put('docs/decisions/0001-first.md', '# First\n');
    expect(check().problems).toEqual([]);

    put(
      'docs/b.md',
      '# B\n\n[no](gone.md)\n![img](images/none.png)\n[anchor](other.md#nope) [self](#x)\n[ref]: gone2.md\n',
    );
    const { status, problems } = check();
    expect(status).toBe(1);
    expect(rows(problems)).toEqual([
      'link docs/b.md:3',
      'link docs/b.md:4',
      'anchor docs/b.md:5',
      'anchor docs/b.md:5',
      'link docs/b.md:6',
    ]);
  });

  it('wants every backticked repository path to exist, except placeholders, globs and build output', () => {
    manifest();
    put('runtime/scripts/a.mjs', '');
    put(`${SKILL}/runtime/defaults.json`, '{}');
    put('docs/decisions/0041-deps.md', '# Deps\n\n`runtime/gone.ts` and `docs/design/x.md`\n');
    put(
      'docs/a.md',
      [
        '# A',
        '`runtime/scripts/a.mjs` `runtime/scripts/a.mjs --check` `runtime/scripts/a.mjs#main` `runtime/scripts/`',
        '`runtime/defaults.json` `docs/decisions/0041` `runtime/packages/cli/dist/main.js`',
        '`runtime/<pkg>/x.ts` `schemas/**` `docs/{a,b}.md` `skills/*/bundle` `runtime/.../x`',
      ].join('\n'),
    );
    expect(check().problems).toEqual([]);

    put('docs/b.md', '# B\n\n`runtime/scripts/gone.mjs`\n`schemas/none.json` `docs/decisions/0099`\n');
    expect(rows(check().problems)).toEqual(['path docs/b.md:3', 'path docs/b.md:4', 'path docs/b.md:4']);
  });

  it('lets a row of the ADR index repeat a path that the title of its record names, and nothing else', () => {
    const link = '[0001](decisions/0001-first.md)';
    put('docs/decisions/0001-first.md', '# 0001 Old documents in `docs/old/`\n\n`docs/body.md`\n');
    put('docs/adr-index.md', `# ADR index\n\n| ${link} | Old documents in \`docs/old/\` |\n`);
    expect(check().problems).toEqual([]);

    // A path of the record's body, a line without a link to a record, and the same row in another document still fail.
    put('docs/adr-index.md', `# ADR index\n\n| ${link} | \`docs/body.md\` |\n\`docs/old/\`\n`);
    put('docs/b.md', `# B\n\n| ${link} | Old documents in \`docs/old/\` |\n`);
    expect(rows(check().problems)).toEqual([
      'path docs/adr-index.md:3',
      'path docs/adr-index.md:4',
      'path docs/b.md:3',
    ]);
  });

  it('refuses a link or a path into the archived planning folders outside docs/decisions', () => {
    put('docs/design/plan.md', '# Plan\n');
    put('docs/research/note.md', '# Note\n');
    put('docs/decisions/0001-first.md', '# First\n\n[plan](../design/plan.md) `docs/research/note.md`\n');
    expect(check().problems).toEqual([]);

    put('docs/a.md', '# A\n\n[plan](design/plan.md)\n`docs/research/note.md`\n```\nsee docs/design/plan.md\n```\n');
    expect(rows(check().problems)).toEqual(['archived docs/a.md:3', 'archived docs/a.md:4', 'archived docs/a.md:6']);
  });
});

describe('check-docs: technical documents', () => {
  it('holds a document that says what it applies to to the whole format', () => {
    put('runtime/a.test.ts', '');
    put('docs/install.md', '# Install\n');
    put('docs/architecture.md', technical('architecture'));
    expect(check().problems).toEqual([]);

    put('docs/hooks.md', '# Hooks\n\n## Body\n\nApplies to: 4.x\n\n## Invariants\n\n- one\n\n## Appendix\n\nText.\n');
    const messages = check().problems.map((p) => p.message);
    expect(messages).toHaveLength(3);
    expect(messages.join('\n')).toMatch(/purpose line/);
    expect(messages.join('\n')).toMatch(/Read next/);
    expect(messages.join('\n')).toMatch(/Invariants/);
  });

  it('leaves a document of the older format alone by default, and --final refuses it; guides are exempt', () => {
    fullSet();
    put('docs/testing.md', '# Testing\n\n## Layers\n');
    expect(check().problems).toEqual([]);
    const final = check(['--final']);
    expect(final.problems.every((p) => p.rule === 'heading' && p.path === 'docs/testing.md')).toBe(true);
    expect(final.problems.length).toBeGreaterThanOrEqual(3);
  });
});

describe('check-docs: generated blocks and images', () => {
  const open = (extra = ''): string => `<!-- generated by scripts/gen-docs.mjs: cli-commands; do not edit${extra} -->`;
  const close = '<!-- /generated -->';
  const hash = (body: string): string => createHash('sha256').update(body).digest('hex').slice(0, 16);

  it('wants every generated block to be opened and closed once', () => {
    put('docs/a.md', `# A\n\n${open()}\n\nrows\n\n${close}\n\n\`\`\`\n${close}\n\`\`\`\n`);
    expect(check().problems).toEqual([]);
    put('docs/b.md', `# B\n\n${open()}\nrows\n`);
    put('docs/c.md', `# C\n\n${close}\n`);
    put('docs/d.md', `# D\n\n${open()}\n${open()}\n${close}\n`);
    expect(rows(check().problems)).toEqual(['generated docs/b.md:3', 'generated docs/c.md:3', 'generated docs/d.md:4']);
  });

  it('checks the hash of a block when the marker carries one, whatever the line endings', () => {
    const body = 'one\ntwo\n';
    put('docs/a.md', `# A\r\n\r\n${open(`; hash=${hash(body)}`)}\r\none\r\ntwo\r\n${close}\r\n`);
    expect(check().problems).toEqual([]);
    put('docs/a.md', `# A\n\n${open(`; hash=${hash(body)}`)}\none\nedited\n${close}\n`);
    expect(check().problems).toMatchObject([{ rule: 'generated', line: 3 }]);
  });

  it('wants the images of the documents to be small', () => {
    put('docs/images/big.png', Buffer.alloc(600 * 1024));
    put('docs/a.md', '# A\n');
    expect(check().problems).toMatchObject([{ rule: 'image', path: 'docs/images/big.png' }]);
  });
});

describe('check-docs: the Vietnamese README', () => {
  const english = '# M\n\n## Install\n\n## Use\n\n### Sub\n';

  it('wants the same number of top-level sections and Vietnamese text with its tone marks', () => {
    put('README.md', english);
    put('README.vi.md', `# M\n\n## ${VI_TEXT}\n\n## ${VI_TEXT}\n\n\`khong duoc\` [x](#m)\n`);
    expect(check().problems).toEqual([]);

    put('README.vi.md', `# M\n\n## ${VI_TEXT}\n\nCong cu khong ghi, chi doc duoc.\n`);
    const { problems } = check();
    expect(rows(problems)).toEqual([
      'readme-vi README.vi.md:1',
      'readme-vi README.vi.md:5',
      'readme-vi README.vi.md:5',
    ]);
    expect(problems.map((p) => p.message).join('\n')).toMatch(/sections[\s\S]*khong[\s\S]*duoc/);

    put('README.vi.md', '# M\n\n## Install\n\n## Use\n');
    expect(
      check()
        .problems.map((p) => p.message)
        .join('\n'),
    ).toMatch(/no Vietnamese/);
  });
});

describe('check-docs: repository addresses', () => {
  it('wants install commands to use the slug of plugin.json; a placeholder passes until --final', () => {
    fullSet();
    const readme = (slug: string): string =>
      `# M\n\n## Install\n\n\`\`\`bash\ngit clone ${slug} agent-workspace\n\`\`\`\n\n## Use\n`;
    put('README.md', readme(`https://github.com/${SLUG}.git`));
    expect(check(['--final']).problems).toEqual([]);

    put('README.md', readme('<repo-url>'));
    expect(check().problems).toEqual([]);
    expect(rows(check(['--final']).problems)).toEqual(['install README.md:6']);

    put('README.md', `# M\n\n## Install\n\n\`\`\`text\n/plugin marketplace add other-owner/fork\n\`\`\`\n\n## Use\n`);
    expect(rows(check().problems)).toEqual(['install README.md:6']);
  });

  it('reads the slug from the plugin.json at the repository root, where the plugin layout keeps it', () => {
    put(`${SKILL}/SKILL.md`, '---\nname: session-skill\n---\n\n# Skill\n');
    put('.claude-plugin/plugin.json', JSON.stringify({ repository: `https://github.com/${SLUG}` }));
    put(
      'docs/a.md',
      `# A\n\nhttps://github.com/${SLUG}\n\n\`\`\`bash\ngit clone https://github.com/${SLUG} x\n\`\`\`\n`,
    );
    expect(check().problems).toEqual([]);

    put('docs/a.md', '# A\n\n```\nclaude plugin marketplace add other-owner/fork\n```\n');
    expect(rows(check().problems)).toEqual(['install docs/a.md:4']);
  });

  it('accepts a local folder as a marketplace and a clone target that is not an address', () => {
    manifest();
    put('docs/a.md', '# A\n\n```\nclaude plugin marketplace add ./path\ngit clone "$REPO" dir\n```\n');
    expect(check().problems).toEqual([]);
  });

  it('reports a GitHub address that is neither the repository nor an allowed project', () => {
    manifest();
    put(
      'docs/a.md',
      `# A\n\nhttps://github.com/${SLUG}/issues https://github.com/nodejs/node https://github.com/<owner>/<repo>\n`,
    );
    expect(check().problems).toEqual([]);
    put('docs/b.md', `# B\n\n[x](https://github.com/${['nobody-known', 'thing'].join('/')})\n`);
    expect(rows(check().problems)).toEqual(['github-url docs/b.md:3']);
  });
});

describe('check-docs: arguments', () => {
  it('exits 2 on an unknown argument and prints one line per problem in text mode', () => {
    expect(spawnSync(process.execPath, [SCRIPT, '--nope']).status).toBe(2);
    put('docs/a.md', '# A\n\n[no](gone.md)\n');
    const text = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
    expect(text.status).toBe(1);
    expect(text.stdout).toMatch(/^docs\/a\.md:3 link /m);
    expect(text.stdout).toMatch(/1 problem/);
  });
});
