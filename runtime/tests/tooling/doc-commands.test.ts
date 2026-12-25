// `scripts/doc-commands.mjs` (ADR 0075 decision 4): every command line a document shows names a real command and real
// options. The catalogue is the real CLI (`help --json`, run from the sources, so no build is needed).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { CLI_NAME } from '@mcs/shared';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as generatorModule from '../../scripts/gen-docs.mjs';
// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as validatorModule from '../../scripts/doc-commands.mjs';

interface Catalogue {
  commands: { command: string }[];
}

interface Extracted {
  line: number;
  text: string;
  inline: boolean;
}

interface Validator {
  extractCommands(markdown: string): Extracted[];
  validateCommand(line: string, catalogue: Catalogue, options?: { mention?: boolean }): string[];
  checkMarkdown(markdown: string, file: string, catalogue: Catalogue): string[];
}

const validator = validatorModule as unknown as Validator;
const { loadCatalogue } = generatorModule as unknown as {
  loadCatalogue: (entry: string) => Promise<Catalogue>;
};

const RUNTIME = join(import.meta.dirname, '..', '..');
const SCRIPT = join(RUNTIME, 'scripts', 'doc-commands.mjs');
const CLI = join(RUNTIME, 'packages', 'cli', 'src', 'main.ts');
const SLOW = 180_000;

let catalogue: Catalogue;
beforeAll(async () => {
  catalogue = await loadCatalogue(CLI);
}, SLOW);

const fence = (tag: string, ...lines: string[]) => ['```' + tag, ...lines, '```', ''].join('\n');
const problems = (markdown: string) => validator.checkMarkdown(markdown, 'docs/x.md', catalogue);
const ok = (line: string): void => {
  expect(validator.validateCommand(line, catalogue), line).toEqual([]);
};
const bad = (line: string, pattern: RegExp): void => {
  expect(validator.validateCommand(line, catalogue).join('\n'), line).toMatch(pattern);
};

describe('extractCommands', () => {
  it('takes the command lines of sh, bash, powershell and console blocks with their line numbers', () => {
    const markdown = [
      'text',
      fence('sh', '$MCS discover'),
      fence('bash', '# a comment', `${CLI_NAME} init --name "A b"`, 'echo done'),
      fence('powershell', 'caw status'),
      fence('console', '$ node scripts/mcs.mjs version', 'mcs 4.0.0'),
      fence('json', '{ "mcs": 1 }'),
    ].join('\n');
    expect(validator.extractCommands(markdown).map((c) => [c.line, c.text])).toEqual([
      [3, '$MCS discover'],
      [8, `${CLI_NAME} init --name "A b"`],
      [13, 'caw status'],
      [17, 'node scripts/mcs.mjs version'],
    ]);
    // without a prompt every line of a console block that starts with a program word is a command
    expect(validator.extractCommands(fence('console', `${CLI_NAME} version`)).map((c) => c.text)).toEqual([
      `${CLI_NAME} version`,
    ]);
  });

  it('joins continuation lines with a backslash or a backtick', () => {
    const markdown = fence('bash', '$MCS configure --task a \\', '  --reason "why" \\', '  --set port=1');
    expect(validator.extractCommands(markdown)).toEqual([
      { line: 2, text: '$MCS configure --task a --reason "why" --set port=1', inline: false },
    ]);
    const power = fence('powershell', `${CLI_NAME} stop \``, '  --task a', `${CLI_NAME} version`);
    expect(validator.extractCommands(power).map((c) => c.text)).toEqual([
      `${CLI_NAME} stop --task a`,
      `${CLI_NAME} version`,
    ]);
  });

  it('ignores a block marked text and takes inline code that starts with a program word', () => {
    const markdown = [
      fence('text', `${CLI_NAME} nothing-at-all --x`),
      'Run `$MCS doctor` or `caw stop`, not `mcs.cli/1` or `mcs` alone.',
      '2. `node "${CLAUDE_SKILL_DIR}/scripts/mcs.mjs" <command>` needs Node.',
    ].join('\n');
    expect(validator.extractCommands(markdown).map((c) => [c.line, c.text, c.inline])).toEqual([
      [5, '$MCS doctor', true],
      [5, 'caw stop', true],
      [6, 'node "${CLAUDE_SKILL_DIR}/scripts/mcs.mjs" <command>', true],
    ]);
  });

  it('reads $CAW, the name SKILL.md gives the launcher, like $MCS', () => {
    const markdown = [fence('sh', '$CAW discover'), 'Run `$CAW stop --bogus`.', '    ${CAW} frob'].join('\n');
    expect(validator.extractCommands(markdown).map((c) => c.text)).toEqual([
      '$CAW discover',
      '$CAW stop --bogus',
      '${CAW} frob',
    ]);
    expect(problems(markdown).join('\n')).toMatch(/unknown option --bogus[\s\S]*unknown command 'frob'/);
    bad('$CAW configure --reason why', /configure needs --task/);
  });

  it('takes a line outside a block that starts with $MCS or with node and the launcher', () => {
    const markdown = ['    $MCS frob', 'node scripts/caw.mjs status', 'caw is the program.'].join('\n');
    expect(validator.extractCommands(markdown).map((c) => c.line)).toEqual([1, 2]);
  });
});

describe('validateCommand', () => {
  it('passes valid lines, with placeholders, comments, synopsis brackets and pipes', () => {
    ok('$MCS discover');
    ok('$MCS init --name "Nightly build"   # creates the task');
    ok('$MCS configure --task <slug> --set KEY=JSON ... [--unset KEY] --reason "<why>"');
    ok('$MCS start --task <slug> --port <port>');
    ok(`${CLI_NAME} help hooks install`);
    ok(`${CLI_NAME} help <command>`);
    ok(`${CLI_NAME} <command> --repo <dir>`);
    ok('node "${CLAUDE_SKILL_DIR}/scripts/mcs.mjs" <command>');
    ok('node skills/example-skill/scripts/caw.mjs version --short');
    ok('caw wait --session "$ID" --until completed --timeout 8h');
    ok('caw wait [--task SLUG] --session ID --until needs_you|turn_ended|completed|failed|ended');
    ok('caw events [--task SLUG] [--follow] [--since SEQ] [--kind session[,agent,tool_call,...]|all] [--json]');
    ok('caw events --follow --json | head -n 5');
    ok('caw config set terminal.args \'["--model","x"]\'');
    ok('caw --version');
    ok(`${CLI_NAME} sessions list --user`);
    ok(`${CLI_NAME} export --help`);
    ok(`${CLI_NAME} status --json > status.json 2>&1`);
  });

  it('passes the usage line the CLI itself prints for every command', () => {
    for (const { usage } of catalogue.commands as unknown as { usage: string }[]) {
      expect(validator.validateCommand(usage, catalogue, { mention: true }), usage).toEqual([]);
    }
  });

  it('passes a command that the catalogue lists as an alias', () => {
    ok(`${CLI_NAME} init-task --name a`);
    ok(`${CLI_NAME} backup create --task a`);
  });

  it('reports an unknown command', () => {
    bad(`${CLI_NAME} frobnicate --task a`, /unknown command 'frobnicate'/);
    bad(`${CLI_NAME} help frobnicate`, /unknown command 'frobnicate'/);
    bad(`${CLI_NAME} --task a status`, /unknown command|expected a command/);
  });

  it('reports an unknown option and an option of another command', () => {
    bad(`${CLI_NAME} status --frob`, /unknown option --frob .*status/);
    bad(`${CLI_NAME} stop --task a --dry-run`, /unknown option --dry-run .*stop/);
    bad(`${CLI_NAME} init --name a -x`, /unknown option -x/);
    expect(validator.validateCommand(`${CLI_NAME} status --frob`, catalogue, { mention: true })).toHaveLength(1);
  });

  it('reports a missing required option, except in a mention and where the app is the default', () => {
    bad(`${CLI_NAME} configure --reason why`, /configure needs --task/);
    bad(`${CLI_NAME} decide --task a --title b`, /decide needs --decision/);
    bad(`${CLI_NAME} wait --session x`, /needs --until/);
    bad(`${CLI_NAME} wait --repo . --session x --until completed`, /needs --task/);
    expect(validator.validateCommand(`${CLI_NAME} hooks enable`, catalogue, { mention: true })).toEqual([]);
    ok(`${CLI_NAME} events --follow`);
    ok(`${CLI_NAME} usage --user`);
  });

  it('reports --json after -- and unexpected positionals', () => {
    bad(`${CLI_NAME} status -- --json`, /--json.*after --/);
    bad(`${CLI_NAME} status now`, /unexpected argument 'now'/);
    bad(`${CLI_NAME} config get a b`, /unexpected argument 'b'/);
  });
});

describe('checkMarkdown', () => {
  it('reports each problem with file and line', () => {
    const markdown = [
      '# T',
      '',
      fence('sh', `${CLI_NAME} version`, `${CLI_NAME} frobnicate`, `${CLI_NAME} stop --bogus`),
    ].join('\n');
    expect(problems(markdown)).toEqual([
      expect.stringMatching(/^docs\/x\.md:5: unknown command 'frobnicate'/),
      expect.stringMatching(/^docs\/x\.md:6: unknown option --bogus/),
    ]);
  });
});

describe('doc-commands.mjs as a command', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function run(root?: string) {
    const result = spawnSync(
      process.execPath,
      ['--conditions=@mcs/source', SCRIPT, '--cli', CLI, ...(root === undefined ? [] : ['--root', root])],
      { cwd: RUNTIME, encoding: 'utf8' },
    );
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  }

  function tree(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'mcs-doc-commands-'));
    roots.push(root);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  }

  it(
    'checks docs/, README*.md and skills/, and not the bundle, the ADRs or the design notes',
    () => {
      const wrong = fence('sh', `${CLI_NAME} frobnicate`);
      const root = tree({
        'docs/a.md': wrong,
        'docs/deep/b.md': wrong,
        'README.md': wrong,
        'README.vi.md': wrong,
        'skills/s/SKILL.md': wrong,
        'skills/s/bundle/c.md': wrong,
        'docs/decisions/0001-x.md': wrong,
        'docs/design/00-x.md': wrong,
        'CHANGELOG.md': wrong,
      });
      const result = run(root);
      expect(result.status).toBe(1);
      const files = [...result.out.matchAll(/^(\S+):\d+: /gm)].map((m) => m[1]).sort();
      expect(files).toEqual(['README.md', 'README.vi.md', 'docs/a.md', 'docs/deep/b.md', 'skills/s/SKILL.md']);
    },
    SLOW,
  );

  it(
    'accepts the committed documents of this repository',
    () => {
      const result = run();
      expect(result.out).not.toMatch(/^\S+:\d+: /m);
      expect(result.status).toBe(0);
    },
    SLOW,
  );
});
