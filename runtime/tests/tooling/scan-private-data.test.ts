// `scripts/scan-private-data.mjs` run on throw-away repositories and folders (ADR 0076 decision 2). Every "leak" below is
// synthetic and is built at run time, so this file itself holds nothing the scanner or the text gate would report.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCANNER = resolve(import.meta.dirname, '..', '..', 'scripts', 'scan-private-data.mjs');
const gitInstalled = spawnSync('git', ['--version']).status === 0;

// ---- synthetic private values ----------------------------------------------------------------------------------------

const j = (...parts: string[]): string => parts.join('');

const LOCAL_PART = j('quentin', '.', 'marlowe');
const EMAIL = j(LOCAL_PART, '@', 'corp-widgets', '.', 'com');
const PERSON = j('Quentin', ' ', 'Marlowe');
const HOME_NAME = j('qmarlowe', '-zz');
const HOME_PATH = j('C:', '\\', 'Users', '\\', HOME_NAME, '\\', 'notes.txt');
const WORKSPACE = j('zephyr', 'vault');
const DRIVE_PATH = j('D:', '/', WORKSPACE, '/private/notes');
const RANDOM_UUID = j('3f9a1c7e', '-5b2d-', '4e8a-', '9c41-', 'd07b6a2f5e13');
const OTHER_UUID = j('8c2e4b90', '-17fa-', '4d63-', 'a5b2-', '6e9d0c1f7a48');
const SYNTHETIC_UUID = j('1a2b3c4d', '-0000-4000-8000-', '000000000007');
const TOKEN = j('gh', 'p_', 'A1b2C3d4E5f6'.repeat(3));
const TERM = j('Nightshade', ' Initiative');

const NOREPLY = '1234+robot@users.noreply.github.com';

// ---- throw-away folders and repositories -----------------------------------------------------------------------------

let base = '';
let repo = '';

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'mcs-scan-'));
  repo = join(base, 'repo');
  mkdirSync(repo);
  writeFileSync(join(base, 'gitconfig'), '');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

interface Identity {
  readonly name: string;
  readonly email: string;
}

const ROBOT: Identity = { name: 'Build Robot', email: NOREPLY };

function gitEnv(identity: Identity = ROBOT): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(base, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

function git(args: readonly string[], identity?: Identity, input?: string): string {
  const result = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: gitEnv(identity),
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ${args[0] ?? ''} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(rel: string, content: string | Buffer, root = repo): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

function init(): void {
  git(['init', '--quiet', '--initial-branch=main']);
  git(['config', 'core.autocrlf', 'false']);
}

/** Stages everything and commits; returns the 8-character sha. */
function commit(message = 'step', identity?: Identity): string {
  git(['add', '-A'], identity);
  git(['commit', '--quiet', '--allow-empty', '-m', message], identity);
  return git(['rev-parse', 'HEAD']).slice(0, 8);
}

// ---- running the scanner ---------------------------------------------------------------------------------------------

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface Options {
  readonly root?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly nodeArgs?: readonly string[];
}

function scan(args: readonly string[] = [], options: Options = {}): Run {
  const result = spawnSync(
    process.execPath,
    [...(options.nodeArgs ?? []), SCANNER, '--root', options.root ?? repo, ...args],
    { encoding: 'utf8', env: options.env ?? gitEnv(), maxBuffer: 64 * 1024 * 1024 },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

interface Finding {
  readonly rule: string;
  readonly severity: 'finding' | 'review';
  readonly entry?: string;
  readonly source: string;
  readonly path: string | null;
  readonly ref: string | null;
  readonly line: number | null;
  readonly treeLine: number | null;
  readonly commits: number;
  readonly firstCommit: string | null;
  readonly inTree: boolean;
  readonly treePath?: string;
  readonly match?: string;
}

interface Document {
  readonly schema: string;
  readonly counts: Record<string, number>;
  readonly findings: Finding[];
  readonly identities: {
    readonly id: string;
    readonly domainClass: string;
    readonly commits: number;
    readonly tags: number;
    readonly finding: boolean;
    readonly email?: string;
  }[];
  readonly refs: string[];
  readonly stats: { commits: number; commitsWithFindings: number; treeFiles: number; binarySkipped: number };
}

function scanJson(args: readonly string[] = [], options: Options = {}): Run & { doc: Document } {
  const result = scan(['--json', ...args], options);
  expect(result.stderr).not.toContain('internal error');
  return { ...result, doc: JSON.parse(result.stdout) as Document };
}

const rules = (doc: Document): string[] => doc.findings.map((finding) => finding.rule).sort();

function only(doc: Document, rule: string): Finding {
  const found = doc.findings.filter((finding) => finding.rule === rule);
  expect(found, `findings of rule ${rule}`).toHaveLength(1);
  return found[0]!;
}

/** No output channel may hold any of the values (compared without case). */
function expectAbsent(run: Run, ...values: string[]): void {
  const all = `${run.stdout}\n${run.stderr}`.toLowerCase();
  for (const value of values) expect(all).not.toContain(value.toLowerCase());
}

// ---- history ---------------------------------------------------------------------------------------------------------

describe.runIf(gitInstalled)('history and tree', () => {
  it('finds a leak that was added and removed again: in the history, not in the tree', () => {
    init();
    write('a.txt', 'clean\n');
    commit();
    write('a.txt', `clean\ncontact ${EMAIL}\n`);
    const adding = commit();
    write('a.txt', 'clean\n');
    commit();

    const history = scanJson(['--history']);
    expect(history.status).toBe(1);
    expect(history.doc.schema).toBe('mcs.private-scan/1');
    expect(only(history.doc, 'email')).toMatchObject({
      severity: 'finding',
      source: 'content',
      path: 'a.txt',
      line: 2,
      commits: 1,
      firstCommit: adding,
      inTree: false,
    });
    expect(history.doc.stats).toMatchObject({ commits: 3, commitsWithFindings: 1 });
    expect(history.doc.refs).toContain('refs/heads/main');

    const tree = scanJson(['--tree']);
    expect(tree.status).toBe(0);
    expect(tree.doc.findings).toEqual([]);
  });

  it('runs tree and history by default and merges them: first commit, commit count and the line in the tree', () => {
    init();
    write('a.txt', `x\n${HOME_PATH}\n`);
    const first = commit();
    write('a.txt', `x\ny\nz\n${HOME_PATH}\n${HOME_PATH}\n`);
    commit();

    const run = scanJson();
    expect(run.status).toBe(1);
    expect(only(run.doc, 'home-path')).toMatchObject({
      path: 'a.txt',
      line: 2,
      treeLine: 4,
      commits: 2,
      firstCommit: first,
      inTree: true,
    });
  });

  it('finds a leak that only ever was in a file path, a commit message, a tag name or another branch', () => {
    init();
    write('a.txt', 'clean\n');
    commit();
    write(`notes/${EMAIL}.txt`, 'nothing inside\n');
    const added = commit();
    unlinkSync(join(repo, 'notes', `${EMAIL}.txt`));
    commit();
    const message = commit(`subject\n\nwritten from ${HOME_PATH}`);
    git(['tag', `seen-by-${EMAIL}`]);
    git(['checkout', '--quiet', '-b', 'side']);
    write('side.txt', `${TOKEN}\n`);
    const side = commit();
    git(['checkout', '--quiet', 'main']);

    const run = scanJson(['--history']);
    expect(run.status).toBe(1);
    const byPath = run.doc.findings.find((finding) => finding.rule === 'email' && finding.source === 'path');
    expect(byPath).toMatchObject({ firstCommit: added, inTree: false });
    expect(run.doc.findings.find((finding) => finding.source === 'commit-message')).toMatchObject({
      rule: 'home-path',
      firstCommit: message,
      line: 3,
      path: null,
    });
    expect(run.doc.findings.find((finding) => finding.source === 'ref-name')).toMatchObject({
      rule: 'email',
      firstCommit: message,
    });
    expect(only(run.doc, 'secret')).toMatchObject({ path: 'side.txt', firstCommit: side, inTree: false });
    expectAbsent(run, EMAIL, LOCAL_PART, HOME_NAME, TOKEN);
  });

  it('reads an annotated tag: its message and its tagger identity', () => {
    init();
    commit();
    git(['tag', '-a', 'v1', '-m', `signed off in ${HOME_PATH}`], { name: PERSON, email: EMAIL });

    const run = scanJson(['--history']);
    expect(rules(run.doc)).toEqual(['git-identity', 'home-path']);
    expect(only(run.doc, 'home-path')).toMatchObject({ source: 'tag-message', ref: 'refs/tags/v1' });
    expect(run.doc.identities.find((identity) => identity.finding)).toMatchObject({ commits: 0, tags: 1 });
    expectAbsent(run, EMAIL, PERSON, HOME_NAME);
  });

  it('counts a renamed file once and reports a leak written while resolving a merge at the merge commit', () => {
    init();
    write('old.txt', `one\ntwo\nthree\nfour\n${HOME_PATH}\n`);
    write('shared.txt', 'base\n');
    const first = commit();
    git(['mv', 'old.txt', 'new.txt']);
    commit('rename');

    git(['checkout', '--quiet', '-b', 'side']);
    write('shared.txt', 'side\n');
    write('side-only.txt', `${TOKEN}\n`);
    const sideCommit = commit('side');
    git(['checkout', '--quiet', 'main']);
    write('shared.txt', 'main\n');
    commit('main');
    spawnSync('git', ['-C', repo, 'merge', '--no-ff', '--no-commit', 'side'], { env: gitEnv() });
    write('shared.txt', `main and side, see ${EMAIL}\n`);
    const merge = commit('merge');

    const run = scanJson(['--history']);
    expect(only(run.doc, 'home-path')).toMatchObject({ path: 'old.txt', commits: 1, firstCommit: first, inTree: true });
    expect(only(run.doc, 'secret')).toMatchObject({ commits: 1, firstCommit: sideCommit });
    expect(only(run.doc, 'email')).toMatchObject({ path: 'shared.txt', line: 1, commits: 1, firstCommit: merge });
  });

  it('keeps one finding, with its first commit, for a value in a renamed file', () => {
    init();
    write('old.txt', `one\ntwo\n${TOKEN}\n`);
    const first = commit();
    git(['mv', 'old.txt', 'new.txt']);
    commit('rename');

    const run = scanJson();
    expect(run.doc.findings).toHaveLength(1);
    expect(only(run.doc, 'secret')).toMatchObject({
      path: 'old.txt',
      treePath: 'new.txt',
      treeLine: 3,
      commits: 1,
      firstCommit: first,
      inTree: true,
    });
    expect(run.doc.counts['secret']).toBe(1);
    expect(scan().stdout).toContain('old.txt (now new.txt)');
  });

  it('follows a chain of renames, also one made while resolving a merge', () => {
    init();
    write('a.txt', `one\ntwo\nthree\nfour\n${TOKEN}\n`);
    write('shared.txt', 'base\n');
    const first = commit();
    git(['mv', 'a.txt', 'b.txt']);
    write('b.txt', `ONE\ntwo\nthree\nfour\n${TOKEN}\n`);
    commit('rename and edit');

    git(['checkout', '--quiet', '-b', 'side']);
    write('shared.txt', 'side\n');
    commit('side');
    git(['checkout', '--quiet', 'main']);
    write('shared.txt', 'main\n');
    commit('main');
    spawnSync('git', ['-C', repo, 'merge', '--no-ff', '--no-commit', 'side'], { env: gitEnv() });
    write('shared.txt', 'main and side\n');
    git(['mv', 'b.txt', 'c.txt']);
    commit('merge');

    const run = scanJson();
    expect(run.doc.findings).toHaveLength(1);
    expect(only(run.doc, 'secret')).toMatchObject({ path: 'a.txt', treePath: 'c.txt', firstCommit: first });
  });

  it('keeps a second row for a renamed copy when the first name has the value again', () => {
    init();
    write('old.txt', `one\n${TOKEN}\n`);
    const first = commit();
    git(['mv', 'old.txt', 'new.txt']);
    commit('rename');
    write('old.txt', `${TOKEN}\n`);
    commit('again');

    const run = scanJson();
    expect(run.doc.findings).toMatchObject([
      { path: 'new.txt', treeLine: 2, firstCommit: first, inTree: true },
      { path: 'old.txt', treeLine: 1, firstCommit: first, inTree: true },
    ]);
  });

  it('matches an expression anchored at the end against CRLF lines that are only in the history', () => {
    init();
    const list = join(base, 'anchored.txt');
    writeFileSync(list, `/${TERM}$/i\n`);
    write('a.txt', 'clean\r\n');
    commit();
    write('a.txt', `clean\r\nabout ${TERM}\r\n`);
    const adding = commit();
    write('a.txt', 'clean\r\n');
    commit();
    git(['commit', '--quiet', '--allow-empty', '--cleanup=verbatim', '-m', `about ${TERM}\r\nmore\r\n`]);

    const run = scanJson(['--history', '--blocklist', list]);
    expect(run.status).toBe(1);
    expect(run.doc.findings).toMatchObject([
      { source: 'content', path: 'a.txt', line: 2, firstCommit: adding, inTree: false },
      { source: 'commit-message', line: 1 },
    ]);
  });

  it('limits the history to the refs given with --ref, and refuses an unknown one', () => {
    init();
    commit();
    git(['checkout', '--quiet', '-b', 'side']);
    write('side.txt', `${TOKEN}\n`);
    commit();
    git(['checkout', '--quiet', 'main']);

    const main = scanJson(['--history', '--ref', 'main']);
    expect(main.status).toBe(0);
    expect(main.doc.refs).toEqual(['refs/heads/main']);
    expect(scanJson(['--history', '--ref', 'main', 'side']).status).toBe(1);

    const unknown = scan(['--history', '--ref', j('no-such-', HOME_NAME)]);
    expect(unknown.status).toBe(2);
    expectAbsent(unknown, HOME_NAME);
  });

  it('accepts a repository without any commit', () => {
    init();
    const run = scanJson();
    expect(run.status).toBe(0);
    expect(run.doc.stats.commits).toBe(0);
  });

  it('skips binary files, but not a text file that the attributes call binary', () => {
    init();
    write('image.bin', Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(`${EMAIL}\n`)]));
    write('.gitattributes', '*.dat binary\n');
    write('hidden.dat', `${TOKEN}\n`);
    write('wide.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${HOME_PATH}\r\n`, 'utf16le')]));
    const first = commit();

    const run = scanJson();
    expect(rules(run.doc)).toEqual(['home-path', 'secret']);
    expect(only(run.doc, 'secret')).toMatchObject({ path: 'hidden.dat', line: 1, firstCommit: first, inTree: true });
    expect(only(run.doc, 'home-path')).toMatchObject({ path: 'wide.txt', firstCommit: first, inTree: true });
    expect(run.doc.stats.binarySkipped).toBe(1);
  });
});

// ---- identities ------------------------------------------------------------------------------------------------------

describe.runIf(gitInstalled)('git identities', () => {
  it('reports an address that is not noreply, as a hash, a domain class and a commit count', () => {
    init();
    commit('one', { name: PERSON, email: EMAIL });
    commit('two', { name: PERSON, email: EMAIL });

    const run = scanJson(['--history']);
    expect(run.status).toBe(1);
    const id = createHash('sha256').update(EMAIL.toLowerCase()).digest('hex').slice(0, 8);
    expect(run.doc.identities).toEqual([{ id, domainClass: 'company', commits: 2, tags: 0, finding: true }]);
    expect(only(run.doc, 'git-identity')).toMatchObject({ source: 'identity', commits: 2 });
    expectAbsent(run, EMAIL, LOCAL_PART, PERSON);
  });

  it('treats an empty address as not noreply, until it is allowed', () => {
    init();
    git(
      ['fast-import', '--quiet'],
      undefined,
      'commit refs/heads/main\ncommitter Robot <> 1700000000 +0000\ndata 4\nstep\n',
    );

    const run = scanJson(['--history']);
    expect(run.status).toBe(1);
    expect(run.doc.identities).toMatchObject([{ domainClass: 'other', commits: 1, finding: true }]);
    expect(scanJson(['--history', '--allow-identity', '^$']).status).toBe(0);
  });

  it('lets noreply addresses and an --allow-identity match pass', () => {
    init();
    commit('one', ROBOT);
    commit('two', { name: 'Assistant', email: 'noreply@anthropic.com' });
    commit('three', { name: PERSON, email: EMAIL });

    expect(scanJson(['--history']).status).toBe(1);
    const allowed = scanJson(['--history', '--allow-identity', j('@corp-widgets', '\\.com$')]);
    expect(allowed.status).toBe(0);
    expect(allowed.doc.identities).toHaveLength(3);
    expect(allowed.doc.identities.every((identity) => !identity.finding)).toBe(true);
  });
});

// ---- rules on a plain folder -----------------------------------------------------------------------------------------

function scanFolder(files: Record<string, string>, args: readonly string[] = []): Run & { doc: Document } {
  for (const [rel, content] of Object.entries(files)) write(rel, content);
  return scanJson(['--tree', ...args]);
}

describe('rules', () => {
  it('passes placeholder home paths and fails a real-looking one in every spelling', () => {
    const clean = scanFolder({
      'ok.txt': [
        'C:\\Users\\x\\a',
        'C:\\Users\\me\\a',
        'C:\\\\Users\\\\fixture\\\\a',
        '/home/user/a',
        '/Users/someone/a',
        'C:\\Users\\<name>\\a',
        '/home/$USER/a',
        'https://site.example/home/page',
        '',
      ].join('\n'),
    });
    expect(clean.doc.findings).toEqual([]);
    expect(clean.status).toBe(0);

    const spellings = [
      HOME_PATH,
      HOME_PATH.replaceAll('\\', '\\\\'),
      j('/c/', 'Users/', HOME_NAME, '/a'),
      j('/ho', 'me/', HOME_NAME, '/a'),
      j('/Us', 'ers/', HOME_NAME),
      j('projects/C--', 'Users-', HOME_NAME.replace('-', '_'), '-repo'),
    ];
    const dirty = scanFolder({ 'ok.txt': spellings.join('\n') });
    expect(dirty.status).toBe(1);
    expect(new Set(dirty.doc.findings.map((finding) => finding.rule))).toEqual(new Set(['home-path']));
    const lines = new Set(dirty.doc.findings.map((finding) => finding.line));
    expect(dirty.doc.findings.reduce((sum, finding) => sum + finding.commits, 0)).toBe(0);
    // The five spellings of one name are one finding (first line 1); the slug writes it differently.
    expect([...lines].sort()).toEqual([1, 6]);
    expectAbsent(dirty, HOME_NAME);
  });

  it('fails token shapes', () => {
    const tokens = [
      j('sk-', 'ant-', 'api03-', 'Zz9'.repeat(10)),
      TOKEN,
      j('github', '_pat_', 'a1B2'.repeat(11)),
      j('xo', 'xb-', '1234567890-abcdef'),
      j('AK', 'IA', 'Q7'.repeat(8)),
      j('npm', '_', 'k3'.repeat(18)),
      j('-----BEGIN ', 'OPENSSH PRIVATE KEY-----'),
    ];
    const run = scanFolder({ 't.txt': tokens.join('\n') });
    expect(run.status).toBe(1);
    expect(run.doc.counts['secret']).toBe(tokens.length);
    expectAbsent(run, ...tokens.slice(0, -1));
  });

  it('passes placeholder and noreply e-mail addresses and asset names', () => {
    const run = scanFolder({
      'm.txt': [
        'a@example.com',
        'b@sub.example.org',
        'c@host.invalid',
        NOREPLY,
        'noreply@anthropic.com',
        'git@github.com:owner/repo.git',
        'logo@2x.png',
        'vitest@5.0.3',
      ].join('\n'),
    });
    expect(run.doc.findings).toEqual([]);
  });

  it('passes synthetic UUIDs and makes a random one a review item that fails only with --strict', () => {
    const files = {
      'u.txt': [
        SYNTHETIC_UUID,
        '00000000-0000-0000-0000-000000000000',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        RANDOM_UUID,
      ].join('\n'),
    };
    const run = scanFolder(files);
    expect(run.status).toBe(0);
    expect(only(run.doc, 'uuid-review')).toMatchObject({ severity: 'review', line: 4 });
    expectAbsent(run, RANDOM_UUID);
    expect(scanFolder(files, ['--strict']).status).toBe(1);
  });

  it('does not hide an ordinary path because a drive folder has the same name', () => {
    const run = scanFolder({ 'scripts/d.txt': j('D:', '/', 'scripts', '/a\n'), 'scripts/t.txt': `${TOKEN}\n` });
    expect(only(run.doc, 'secret').path).toBe('scripts/t.txt');
  });

  it('passes system and placeholder folders on a drive and marks a workspace root for review', () => {
    const clean = scanFolder({
      'd.txt': [
        'C:/Windows/System32',
        'C:\\Program Files\\nodejs',
        'D:/work/a',
        'D:\\\\repo\\\\a',
        'https://site.example/a',
      ].join('\n'),
    });
    expect(clean.doc.findings).toEqual([]);

    const run = scanFolder({ 'd.txt': `${DRIVE_PATH}\n` });
    expect(run.status).toBe(0);
    expect(only(run.doc, 'drive-path-review')).toMatchObject({ severity: 'review', line: 1 });
    expectAbsent(run, WORKSPACE);
    expect(scanFolder({}, ['--strict']).status).toBe(1);
  });
});

// ---- private inputs --------------------------------------------------------------------------------------------------

describe('--blocklist', () => {
  const list = (): string => {
    const file = join(base, 'blocklist.txt');
    writeFileSync(file, `\uFEFF# private terms\r\n${TERM}\r\n\r\n/zz-proj-\\d+/i\r\n`);
    return file;
  };

  it('reports a term by its line number and never prints it, not even inside a path', () => {
    write(`docs/${TERM}/plan.md`, `about the ${TERM.toUpperCase()}\nticket ZZ-PROJ-42\n`);
    const run = scanJson(['--tree', '--blocklist', list()]);
    expect(run.status).toBe(1);
    expect(run.doc.findings.map((finding) => finding.entry).sort()).toEqual([
      'blocklist#2',
      'blocklist#2',
      'blocklist#4',
    ]);
    expectAbsent(run, TERM, 'zz-proj', 'ZZ-PROJ-42');

    const table = scan(['--tree', '--blocklist', list()]);
    expect(table.stdout).toContain('blocklist#2');
    expectAbsent(table, TERM, 'zz-proj');

    const shown = scanJson(['--tree', '--blocklist', list(), '--show']);
    expect(shown.stdout).toContain('ZZ-PROJ-42');
    expect(shown.stderr).toContain('private values');
  });

  it('exits 2 for a missing file or a bad expression, without printing the file content or its path', () => {
    const missing = scan(['--tree', '--blocklist', join(base, HOME_NAME, 'none.txt')]);
    expect(missing.status).toBe(2);
    expectAbsent(missing, HOME_NAME);

    const bad = join(base, 'bad.txt');
    writeFileSync(bad, `${TERM}\n/(${TERM}/i\n`);
    const run = scan(['--tree', '--blocklist', bad]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('line 2');
    expectAbsent(run, TERM);

    writeFileSync(bad, `/(?:)/\n`);
    expect(scan(['--tree', '--blocklist', bad]).status).toBe(2);
  });

  it('ignores the g flag and exits 2, naming the line, for a flag it does not support', () => {
    const file = join(base, 'flags.txt');
    writeFileSync(file, `/${TERM}/gi\n`);
    write('a.txt', `${TERM.toUpperCase()}\n`);
    const run = scanJson(['--tree', '--blocklist', file]);
    expect(run.status).toBe(1);
    expect(only(run.doc, 'blocklist')).toMatchObject({ entry: 'blocklist#1' });
    expectAbsent(run, TERM);

    for (const flags of ['y', 'gid']) {
      writeFileSync(file, `# terms\n/${TERM}/${flags}\n`);
      const refused = scan(['--tree', '--blocklist', file]);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain('line 2');
      expectAbsent(refused, TERM);
    }
  });

  it('reads a UTF-16 list that has a byte order mark, in either byte order', () => {
    const file = join(base, 'wide.txt');
    const text = `\uFEFF# private terms\r\n${TERM}\r\n`;
    write('a.txt', `${TERM}\n`);
    for (const bytes of [Buffer.from(text, 'utf16le'), Buffer.from(text, 'utf16le').swap16()]) {
      writeFileSync(file, bytes);
      const run = scanJson(['--tree', '--blocklist', file]);
      expect(run.status).toBe(1);
      expect(only(run.doc, 'blocklist')).toMatchObject({ entry: 'blocklist#2' });
      expectAbsent(run, TERM);
    }
  });

  it('exits 2, naming only the line, for a list it cannot read as text', () => {
    const file = join(base, 'encoded.txt');
    write('a.txt', `${TERM}\n`);
    const lists: [Buffer, number][] = [
      // An ANSI (Latin-1) list with an accented name: not valid UTF-8.
      [Buffer.from(`${TERM}\nJos\u00e9 ${TERM}\n`, 'latin1'), 2],
      // UTF-16 without a byte order mark, also when the first line is a comment.
      [Buffer.from(`# terms\r\n${TERM}\r\n`, 'utf16le'), 1],
      [Buffer.from(TERM, 'utf16le').swap16(), 1],
    ];
    for (const [bytes, line] of lists) {
      writeFileSync(file, bytes);
      const run = scan(['--tree', '--blocklist', file]);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(`line ${line}`);
      expect(run.stdout).toBe('');
      expectAbsent(run, TERM, 'Nightshade', 'Jos');
    }
  });

  it.runIf(gitInstalled)('keeps the term out of the output when a later step fails', () => {
    init();
    commit();
    const run = scan(['--history', '--blocklist', list(), '--ref', 'no-such-ref']);
    expect(run.status).toBe(2);
    expectAbsent(run, TERM, 'zz-proj');
  });
});

describe('--known-ids-from', () => {
  it('takes session ids from file and folder names and never opens a file there', () => {
    const projects = join(base, 'projects');
    const transcript = join(projects, 'some-project', `${RANDOM_UUID}.jsonl`);
    write(`some-project/${RANDOM_UUID}.jsonl`, 'never read\n', projects);
    write(`some-project/${OTHER_UUID}/subagents/agent-1.jsonl`, 'never read\n', projects);
    chmodSync(transcript, 0o000);
    // A preload that makes any open or read under the folder fail, for platforms where the mode does not stop a read.
    const guard = join(base, 'guard.mjs');
    writeFileSync(
      guard,
      [
        "import fs from 'node:fs';",
        "import { syncBuiltinESMExports } from 'node:module';",
        `const forbidden = ${JSON.stringify(projects)};`,
        "for (const name of ['openSync', 'readFileSync', 'createReadStream', 'open', 'readFile']) {",
        '  const real = fs[name];',
        '  fs[name] = (file, ...rest) => {',
        "    if (String(file).startsWith(forbidden)) throw new Error('forbidden open');",
        '    return real(file, ...rest);',
        '  };',
        '  if (fs.promises[name]) {',
        '    const promised = fs.promises[name];',
        '    fs.promises[name] = (file, ...rest) => {',
        "      if (String(file).startsWith(forbidden)) return Promise.reject(new Error('forbidden open'));",
        '      return promised(file, ...rest);',
        '    };',
        '  }',
        '}',
        'syncBuiltinESMExports();',
      ].join('\n'),
    );
    write('a.txt', `${RANDOM_UUID.toUpperCase()}\n${OTHER_UUID}\n`);

    const run = scanJson(['--tree', '--known-ids-from', projects], {
      nodeArgs: ['--import', pathToFileURL(guard).href],
    });
    chmodSync(transcript, 0o600);
    expect(run.status).toBe(1);
    expect(rules(run.doc)).toEqual(['known-session-id', 'known-session-id']);
    expectAbsent(run, RANDOM_UUID, OTHER_UUID);
  });

  it('exits 2 when the folder cannot be listed', () => {
    const run = scan(['--tree', '--known-ids-from', join(base, HOME_NAME)]);
    expect(run.status).toBe(2);
    expectAbsent(run, HOME_NAME);
  });
});

// ---- output ----------------------------------------------------------------------------------------------------------

describe.runIf(gitInstalled)('output', () => {
  it('holds no address, local part, person or home name in any channel unless --show is given', () => {
    init();
    write(`people/${LOCAL_PART}/${HOME_NAME}.md`, `${EMAIL}\n${HOME_PATH}\n`);
    commit(`by ${EMAIL}`, { name: PERSON, email: EMAIL });
    git(['branch', `wip/${HOME_NAME}`]);
    git(['branch', `wip/${LOCAL_PART}`]);

    for (const args of [[], ['--json'], ['--history'], ['--tree'], ['--strict']]) {
      const run = scan(args);
      expect(run.status).toBe(1);
      expectAbsent(run, EMAIL, LOCAL_PART, HOME_NAME, PERSON);
    }
    const table = scan();
    expect(table.stdout).toContain('| git-identity |');
    expect(table.stdout).toContain('[redacted]');
    expect(table.stdout).toContain('company');

    const shown = scanJson(['--show']);
    expect(shown.stdout).toContain(EMAIL);
    expect(shown.stdout).toContain(HOME_NAME);
    expect(shown.doc.identities[0]?.email).toBe(EMAIL);
  });

  it('writes nothing to the repository and runs nothing the repository names', () => {
    init();
    write('a.txt', 'one\n');
    commit();
    write('a.txt', 'two\n');
    commit();
    const marker = join(base, 'executed');
    const hook = join(base, 'hook.sh');
    writeFileSync(hook, `#!/bin/sh\necho run >> "${marker.replaceAll('\\', '/')}"\n`, { mode: 0o755 });
    const command = hook.replaceAll('\\', '/');
    write('.gitattributes', '*.txt diff=trap\n');
    git(['config', 'diff.trap.textconv', command]);
    git(['config', 'diff.external', command]);
    git(['config', 'core.fsmonitor', command]);
    // A "git" inside the scanned folder must never be picked up, even when the PATH names that folder first.
    write('tools/git', `#!/bin/sh\necho run >> "${marker.replaceAll('\\', '/')}"\n`);
    chmodSync(join(repo, 'tools', 'git'), 0o755);
    write('tools/git.exe', 'not a program');
    write('git.exe', 'not a program');
    const env = gitEnv();
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
    env[pathKey] = [join(repo, 'tools'), '.', env[pathKey] ?? ''].join(delimiter);

    const refs = git(['-c', 'core.fsmonitor=false', 'for-each-ref']);
    const run = scanJson([], { env });
    expect(run.status).toBe(0);
    expect(run.doc.stats.commits).toBe(2);
    expect(git(['-c', 'core.fsmonitor=false', 'for-each-ref'])).toBe(refs);
    expect(existsSync(marker)).toBe(false);
  });
});

// ---- modes and exit codes --------------------------------------------------------------------------------------------

describe('modes and exit codes', () => {
  it.runIf(gitInstalled)('--tree reads only what git lists', () => {
    init();
    write('a.txt', 'clean\n');
    commit();
    write('untracked.txt', `${TOKEN}\n`);
    expect(scanJson(['--tree']).status).toBe(0);
    git(['add', 'untracked.txt']);
    expect(scanJson(['--tree']).status).toBe(1);
  });

  it('walks a folder without git and skips .git, node_modules and dist', () => {
    for (const skipped of ['.git', 'node_modules', 'dist', 'sub/node_modules']) write(`${skipped}/x.txt`, `${TOKEN}\n`);
    write('sub/a.txt', 'clean\n');
    const clean = scanJson(['--tree']);
    expect(clean.status).toBe(0);
    expect(clean.doc.stats.treeFiles).toBe(1);
    write('sub/b.txt', `${TOKEN}\n`);
    expect(only(scanJson(['--tree']).doc, 'secret').path).toBe('sub/b.txt');
  });

  it('exits 2 for usage errors and 3 when the history has no repository or no git', () => {
    expect(scan(['--nonsense']).status).toBe(2);
    expect(scan(['--blocklist']).status).toBe(2);
    expect(scan(['--allow-identity', '(']).status).toBe(2);
    const stray = scan([HOME_NAME]);
    expect(stray.status).toBe(2);
    expectAbsent(stray, HOME_NAME);
    expect(scan(['--tree'], { root: join(base, 'absent') }).status).toBe(2);

    const env = gitEnv();
    env['GIT_CEILING_DIRECTORIES'] = base;
    expect(scan(['--history'], { env }).status).toBe(3);
    expect(scan([], { env }).status).toBe(3);

    const noGit: NodeJS.ProcessEnv = {
      ...Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== 'PATH')),
      PATH: join(base, 'empty'),
    };
    expect(scan(['--history'], { env: noGit }).status).toBe(3);
    expect(scan(['--tree'], { env: noGit }).status).toBe(0);
  });
});

// ---- size ------------------------------------------------------------------------------------------------------------

describe.runIf(gitInstalled)('size', () => {
  /** The scanner streams: a heap this small would not hold the whole log of the generated history. */
  const smallHeap = ['--max-old-space-size=96'];

  it('scans a 3 MB single-line file within the budget', () => {
    init();
    const filler = `${'a'.repeat(512 * 1024)}${'-:/\\.'.repeat(100_000)}`;
    write('long.txt', `${filler} ${EMAIL} ${filler}${'9'.repeat(1024 * 1024)}\n`);
    commit();
    const started = Date.now();
    const run = scanJson([], { nodeArgs: smallHeap });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(only(run.doc, 'email')).toMatchObject({ path: 'long.txt', line: 1, commits: 1, inTree: true });
  }, 60_000);

  it('keeps the line numbers when a line is too long to hold and is read in pieces', () => {
    init();
    const long = 'word '.repeat(1_800_000); // 9 MB, more than twice the piece the reader holds
    write('long.txt', `${long}${TOKEN} ${long}\n${EMAIL}\n`);
    commit();
    const run = scanJson([], { nodeArgs: smallHeap });
    expect(only(run.doc, 'secret')).toMatchObject({ line: 1, treeLine: 1, commits: 1 });
    expect(only(run.doc, 'email')).toMatchObject({ line: 2, treeLine: 2, commits: 1 });
  }, 60_000);

  it('scans a 20,000-commit history within the budget and with a bounded heap', () => {
    init();
    const commits = 20_000;
    const padding = 'lorem ipsum dolor sit amet '.repeat(150);
    const data = (text: string): string => `data ${Buffer.byteLength(text)}\n${text}\n`;
    const stream: string[] = [];
    for (let n = 1; n <= commits; n += 1) {
      const email = n === 7 ? EMAIL : NOREPLY;
      stream.push(
        'commit refs/heads/main\n',
        `committer Build Robot <${email}> ${1_700_000_000 + n} +0000\n`,
        data(`step ${n}`),
        'M 100644 inline log.txt\n',
        data(`${n} ${padding}${n === 11 ? TOKEN : ''}\n`),
      );
    }
    git(['fast-import', '--quiet', '--depth=1'], undefined, stream.join(''));

    const started = Date.now();
    const run = scanJson(['--history'], { nodeArgs: smallHeap });
    expect(Date.now() - started).toBeLessThan(90_000);
    expect(run.status).toBe(1);
    expect(run.doc.stats).toMatchObject({ commits, commitsWithFindings: 2 });
    expect(rules(run.doc)).toEqual(['git-identity', 'secret']);
  }, 180_000);
});
