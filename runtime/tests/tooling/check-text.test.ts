// The text gate (`scripts/check-text.mjs`, ADR 0076 decision 2): Vietnamese letters and private data outside the allowed
// paths. Everything runs on throw-away trees. Every private value and every Vietnamese letter is put together at run time,
// so this file passes the gate that it tests.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as checkModule from '../../scripts/check-text.mjs';

const RUNTIME = join(import.meta.dirname, '..', '..');
const SCRIPT = join(RUNTIME, 'scripts', 'check-text.mjs');
const ALLOW = 'runtime/scripts/check-text.allow';

interface Finding {
  rule: string;
  severity: 'finding' | 'review';
  path: string;
  line: number;
  column: number;
  excerpt?: string;
}
interface Report {
  files: number;
  findings: Finding[];
  unused: { line: number; rule: string; path: string }[];
}
const { checkTree } = checkModule as unknown as { checkTree: (root: string) => Report };

// ---- private values, assembled at run time ---------------------------------------------------------------------------

const VIETNAMESE = `${String.fromCodePoint(0x0110)}${String.fromCodePoint(0x1ed3)}ng b${String.fromCodePoint(0x1ed9)}`;
const MAIL = ['jane.roe', 'corp-domain.com'].join('@');
const PERSON = 'jroe';
const HOME_PATHS = [['C:\\Users\\', PERSON].join(''), ['/home/', PERSON].join(''), ['/Users/', PERSON].join('')];
const TOKENS = [
  ['sk-ant', 'a1B2'.repeat(8)].join('-'),
  ['ghp', 'A1b2'.repeat(9)].join('_'),
  ['github', 'pat', 'Zz9'.repeat(16)].join('_'),
  ['xoxb', '123456789012'].join('-'),
  ['AKIA', 'Q7'.repeat(8)].join(''),
  ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
];
const LONG_HEX = 'ab12'.repeat(10);
const UUID = ['a1b2c3d4', '1f2e', '4a5b', '9c8d', '0a1b2c3d4e5f'].join('-');
const DRIVE_PATH = ['D:', 'acme-internal', 'notes'].join('\\');

// ---- the throw-away tree -----------------------------------------------------------------------------------------------

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mcs-check-text-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(rel: string, content: string | Buffer): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

function run(args: readonly string[] = []): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runJson(): { status: number | null; report: Report } {
  const result = run(['--json']);
  return { status: result.status, report: JSON.parse(result.stdout) as Report };
}

const rows = (report: Report): string[] =>
  report.findings.filter((f) => f.severity === 'finding').map((f) => `${f.rule} ${f.path}:${f.line}`);

describe('check-text: Vietnamese letters', () => {
  const allowedPaths = [
    'README.vi.md',
    'runtime/packages/web/src/i18n/messages/vi.ts',
    'skills/some-skill/bundle/web/assets/vi-AbC123.js',
  ];

  it('fails in a file that no allow entry names, and passes in the allowed paths', () => {
    put(
      ALLOW,
      [
        '# paths that hold Vietnamese text',
        'vietnamese README.vi.md the Vietnamese README',
        'vietnamese runtime/packages/web/src/i18n/messages/vi.ts the message catalogue',
        'vietnamese skills/*/bundle/web/** compiled web assets',
      ].join('\n'),
    );
    for (const path of allowedPaths) put(path, `${VIETNAMESE}\n`);
    expect(runJson().report.findings).toEqual([]);
    expect(runJson().status).toBe(0);

    put('docs/notes.md', `plain line\nwith ${VIETNAMESE} inside\n`);
    const failed = runJson();
    expect(failed.status).toBe(1);
    // One finding per line, at the first Vietnamese letter.
    expect(failed.report.findings).toMatchObject([{ rule: 'vietnamese', path: 'docs/notes.md', line: 2, column: 6 }]);
  });

  it('sees the decomposed (NFD) spelling of a tone mark too', () => {
    put('a.txt', `${String.fromCodePoint(0x1ed9).normalize('NFD')}\n`);
    expect(rows(runJson().report)).toEqual(['vietnamese a.txt:1']);
  });
});

describe('check-text: private data', () => {
  it('fails on an e-mail address, a real-looking home path and each token shape', () => {
    put('mail.txt', `write to ${MAIL}\n`);
    put('home.txt', HOME_PATHS.join('\n'));
    put('token.txt', TOKENS.join('\n'));
    const { status, report } = runJson();
    expect(status).toBe(1);
    expect(rows(report).sort()).toEqual(
      [
        'email mail.txt:1',
        ...HOME_PATHS.map((_, i) => `home-path home.txt:${i + 1}`),
        ...TOKENS.map((_, i) => `secret token.txt:${i + 1}`),
      ].sort(),
    );
  });

  it('reports a Windows home path once, although two spellings of it match', () => {
    put('a.txt', ['C:/Users/', PERSON].join(''));
    expect(rows(runJson().report)).toEqual(['home-path a.txt:1']);
  });

  it('passes placeholder names and placeholder addresses', () => {
    const names = ['x', 'me', 'user', 'fixture', 'example', 'someone', '<name>', '$USER', 'fixture-two'];
    put('homes.txt', names.map((name) => ['/home/', name, '/repo'].join('')).join('\n'));
    put(
      'mails.txt',
      [
        ['someone', 'example.com'].join('@'),
        ['someone', 'mail.example.org'].join('@'),
        ['someone', 'host.invalid'].join('@'),
        ['noreply', 'corp-domain.com'].join('@'),
        ['12345+someone', 'users.noreply.github.com'].join('@'),
      ].join('\n'),
    );
    const { status, report } = runJson();
    expect(report.findings).toEqual([]);
    expect(status).toBe(0);
  });

  it('fails on a long hex string outside the allowed paths; a run of one digit is no hash', () => {
    put('a.ts', `const hash = '${LONG_HEX}';\n`);
    put('zeros.ts', `const none = '${'0'.repeat(64)}';\nconst short = '${'ab12'.repeat(9)}';\n`);
    expect(rows(runJson().report)).toEqual(['long-hex a.ts:1']);

    put(ALLOW, 'long-hex a.ts a frozen test hash\n');
    const allowed = runJson();
    expect(allowed.report.findings).toEqual([]);
    expect(allowed.status).toBe(0);
  });

  it('lists an unknown session id and a workspace path on a drive as review items that do not fail', () => {
    put('notes.md', `session ${UUID}\nsee ${DRIVE_PATH}\n`);
    const { status, report } = runJson();
    expect(report.findings.map((f) => `${f.severity} ${f.rule} ${f.line}`)).toEqual([
      'review uuid-review 1',
      'review drive-path-review 2',
    ]);
    expect(status).toBe(0);
    expect(run().stdout).toContain('2 review items');
  });

  it('shows rule, path, line, column and a redacted excerpt, never the value', () => {
    put('notes/a.txt', `\nkey ${TOKENS[0] ?? ''} of ${MAIL} in ${HOME_PATHS[1] ?? ''}\n`);
    for (const output of [run(), run(['--json'])]) {
      expect(output.status).toBe(1);
      const text = output.stdout + output.stderr;
      for (const value of [TOKENS[0] ?? '', MAIL, PERSON]) expect(text).not.toContain(value);
    }
    expect(run().stdout).toMatch(/^notes\/a\.txt:2:5 secret .*key \[redacted\]/m);
  });

  it('blanks a user name or address local part wherever else its line or path holds it', () => {
    const local = MAIL.slice(0, MAIL.indexOf('@'));
    const longer = `${PERSON}.ops`; // holds the user name of the home path: the longer of the two has to go whole
    put(
      'notes/a.txt',
      [
        `${HOME_PATHS[0] ?? ''}\\repo owner ${PERSON.toUpperCase()}`,
        `${HOME_PATHS[1] ?? ''}/x ; scp ${PERSON}@buildhost:/srv`,
        `mail ${MAIL}, sign as ${local}`,
        // The name that the second hit finds stands next to the first one.
        `${MAIL} for ${PERSON}, ${'w'.repeat(60)} in ${HOME_PATHS[1] ?? ''}`,
        `${[longer, 'corp-domain.com'].join('@')} is ${longer} in ${HOME_PATHS[1] ?? ''}`,
      ].join('\n'),
    );
    put(`notes/${PERSON}.txt`, `${HOME_PATHS[2] ?? ''}\n`);
    put(`C--Users-${PERSON}-repo/${PERSON}.log`, 'empty\n');
    expect(runJson().report.findings).toHaveLength(9);
    for (const output of [run(), run(['--json'])]) {
      expect(output.status).toBe(1);
      const text = (output.stdout + output.stderr).toLowerCase();
      for (const value of [PERSON, local, '.ops']) expect(text).not.toContain(value);
    }
    expect(run().stdout).toContain('repo owner [redacted]');
    expect(run().stdout).toContain('scp [redacted]@buildhost');
  });

  it('never shows a part of a value that the excerpt window would cut', () => {
    put('a.txt', `${TOKENS[0] ?? ''} ${'w'.repeat(20)} ${MAIL}\n`);
    const { report } = runJson();
    for (const finding of report.findings) {
      expect(finding.excerpt).not.toContain('a1B2');
      expect(finding.excerpt).not.toContain('corp-domain');
    }
  });

  it('judges file names too, and hides a private value in a path', () => {
    put(`logs/${MAIL}.txt`, 'empty\n');
    const { status, report } = runJson();
    expect(status).toBe(1);
    expect(report.findings).toMatchObject([{ rule: 'email', line: 0, path: 'logs/[redacted]' }]);
  });
});

describe('check-text: a name found elsewhere', () => {
  const local = MAIL.slice(0, MAIL.indexOf('@'));
  const token = TOKENS[1] ?? '';
  const home = HOME_PATHS[1] ?? '';

  /** The whole report in both formats, lower case: what a person or a log sees. */
  function printed(): string {
    return [run(), run(['--json'])]
      .map((output) => output.stdout + output.stderr)
      .join('')
      .toLowerCase();
  }

  it('is blanked in the excerpts and paths of other lines and other files, whichever comes first', () => {
    // The files that only show the names sort before the one where the rules find them.
    put('a.txt', `key ${token} of ${PERSON.toUpperCase()} and ${local}\n`);
    put(`b/${PERSON}_notes.txt`, `${LONG_HEX}\n`);
    put('z.txt', `${home}\nkey ${token} kept by ${PERSON}\nwrite to ${MAIL}\n`);
    expect(runJson().report.findings).toHaveLength(5);
    const text = printed();
    for (const value of [PERSON, local]) expect(text).not.toContain(value);
    expect(run().stdout).toContain('of [redacted] and [redacted]');
    expect(run().stdout).toContain('b/[redacted]_notes.txt:1:1 long-hex');
  });

  it('is blanked in another piece of a very long line', () => {
    // A line over 4 MiB is judged in pieces: the home path and the token land in different ones.
    put('min.js', `${home} ${'w '.repeat(3 * 1024 * 1024)}${PERSON} ${token}`);
    const { report } = runJson();
    expect(report.findings.map((f) => `${f.rule} ${f.line}`)).toEqual(['home-path 1', 'secret 1']);
    expect(printed()).not.toContain(PERSON);
  });

  it('leaves no part of it where the excerpt window cuts it', () => {
    // The window of the token starts inside the name, or ends inside it.
    const gap = 'w'.repeat(26);
    put('a.txt', `${PERSON} ${gap} ${token}\n${token} ${gap} ${PERSON}\n`);
    put('z.txt', `${home}\n`);
    const { report } = runJson();
    const excerpts = report.findings.filter((f) => f.path === 'a.txt').map((f) => f.excerpt ?? '');
    expect(excerpts).toHaveLength(2);
    expect(excerpts[0]).toMatch(/^\[redacted\] w+ \[redacted\]$/);
    expect(excerpts[1]).toMatch(/^\[redacted\] w+ \[redacted\]$/);
  });

  it('is blanked in an unused allow entry', () => {
    put('z.txt', `${home}\n`);
    put(ALLOW, `long-hex notes/${PERSON}.txt the file was removed\n`);
    expect(runJson().report.unused).toEqual([{ line: 1, rule: 'long-hex', path: 'notes/[redacted].txt' }]);
    expect(printed()).not.toContain(PERSON);
  });

  it('is left alone on other lines when an allow entry accepts the value that holds it', () => {
    put('a.txt', `key ${token} of ${local}\n`);
    put('z.txt', `write to ${MAIL}\n`);
    put(ALLOW, 'email z.txt a sample address\n');
    expect(runJson().report.findings).toMatchObject([{ path: 'a.txt', excerpt: `key [redacted] of ${local}` }]);
  });

  it('is left alone inside a longer word, and when it is too short or a placeholder', () => {
    const short = ['jq', 'corp-domain.com'].join('@');
    const plain = ['test', 'corp-domain.com'].join('@');
    put('a.txt', `key ${token} ${PERSON}s jq test\n`);
    put('z.txt', `${home}\n${short}\n${plain}\n`);
    const [first] = runJson().report.findings;
    expect(first).toMatchObject({ path: 'a.txt', excerpt: `key [redacted] ${PERSON}s jq test` });
  });
});

describe('check-text: what is read', () => {
  it('scans a 5 MB single line in under 2 s', () => {
    const filler = 'var a={b:1,c:"d/e",f:"@g",h:"i:\\\\j",k:/x-y/}; home users ';
    const line = `${filler.repeat(Math.ceil((5 * 1024 * 1024) / filler.length))}${MAIL}`;
    put('min.js', line);
    const started = Date.now();
    const report = checkTree(root);
    expect(Date.now() - started).toBeLessThan(2000);
    const failing = report.findings.filter((f) => f.severity === 'finding');
    expect(failing).toMatchObject([{ rule: 'email', line: 1, column: line.indexOf(MAIL) + 1 }]);
  });

  it('skips binary files and never walks .git, node_modules or dist', () => {
    put('blob.bin', Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(MAIL)]));
    for (const folder of ['.git', 'node_modules', 'dist', 'runtime/packages/a/dist', 'a/node_modules/b']) {
      put(`${folder}/leak.txt`, MAIL);
    }
    const { status, report } = runJson();
    expect(report.findings).toEqual([]);
    expect(status).toBe(0);
  });

  it('in a git work tree skips ignored files and reads untracked ones', () => {
    const init = spawnSync('git', ['init', '--quiet'], { cwd: root });
    expect(init.status).toBe(0);
    put('.gitignore', 'local/\n');
    put('local/leak.txt', MAIL);
    put('new.txt', MAIL);
    expect(rows(runJson().report)).toEqual(['email new.txt:1']);
  });
});

describe('check-text: the allow file', () => {
  const failure = (content: string): string => {
    put(ALLOW, content);
    const result = run();
    expect(result.status).toBe(2);
    return result.stderr;
  };

  it('needs a reason, a known rule and a path that is not everything', () => {
    expect(failure('email a.txt\n')).toContain('line 1');
    expect(failure('# c\nnothing a.txt some reason\n')).toContain('line 2');
    expect(failure('* a.txt some reason\n')).toContain('line 1');
    for (const path of ['*', '**', '**/*', '**/**']) {
      expect(failure(`email ${path} some reason\n`)).toContain('line 1');
    }
  });

  it('pins a secret to its line', () => {
    expect(failure('secret a.txt a test token\n')).toContain('line 1');
    put('a.txt', `${TOKENS[1] ?? ''}\n\n${TOKENS[1] ?? ''}\n`);
    put(ALLOW, 'secret a.txt:1 a test token\n');
    expect(rows(runJson().report)).toEqual(['secret a.txt:3']);
  });

  it('reports an entry that allows nothing and fails', () => {
    put('a.txt', MAIL);
    put(ALLOW, 'email a.txt a sample address\nlong-hex gone.txt the file was removed\n');
    const { status, report } = runJson();
    expect(report.findings).toEqual([]);
    expect(report.unused).toEqual([{ line: 2, rule: 'long-hex', path: 'gone.txt' }]);
    expect(status).toBe(1);
    expect(run().stdout).toContain(`${ALLOW}:2 unused allow entry (long-hex gone.txt)`);
  });

  it('an entry covers its rule only', () => {
    put('a.txt', `${MAIL} ${LONG_HEX}\n`);
    put(ALLOW, 'email a.txt a sample address\n');
    expect(rows(runJson().report)).toEqual(['long-hex a.txt:1']);
  });
});

describe('check-text: arguments', () => {
  it('exits 2 on an unknown argument or a folder that is not there', () => {
    expect(run(['--nope']).status).toBe(2);
    expect(spawnSync(process.execPath, [SCRIPT, '--root', join(root, 'missing')]).status).toBe(2);
  });
});
