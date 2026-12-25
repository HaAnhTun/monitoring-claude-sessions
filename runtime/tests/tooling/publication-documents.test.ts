// The front documents of the public repository and their pictures (CAW-183, ADR 0075): the document set is complete, the
// READMEs show pictures that exist and fit, the user guides link their references, and the guarantees table of
// docs/testing.md names tests that are there.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as checkDocsModule from '../../scripts/check-docs.mjs';
import { REPO } from './tracked-files.ts';

interface Problem {
  rule: string;
  path: string;
  line: number;
  message: string;
}
const { checkDocs } = checkDocsModule as {
  checkDocs: (root: string, options: { final: boolean }) => { problems: Problem[] };
};

const read = (path: string): string => readFileSync(join(REPO, path), 'utf8').replaceAll('\r\n', '\n');
const READMES = ['README.md', 'README.vi.md'];
const IMAGES = 'docs/images';

/** The `[text](target)` and `![text](target)` targets of a document. */
const linksOf = (path: string): string[] =>
  [...read(path).matchAll(/\]\(([^()\s]+)\)/g)].map((match) => (match[1] ?? '').replace(/#.*$/, ''));
const picturesOf = (path: string): string[] =>
  [...read(path).matchAll(/!\[[^\]]+\]\(([^()\s]+)\)/g)].map((match) => match[1] ?? '');

describe('the public document set', () => {
  it('is complete and passes every rule of check-docs --final', () => {
    expect(checkDocs(REPO, { final: true }).problems).toEqual([]);
  });

  it('leaves no folder of documents of the removed engine', () => {
    expect(existsSync(join(REPO, 'docs', 'legacy'))).toBe(false);
  });

  it('names in every install command the repository that plugin.json names', () => {
    const manifest = JSON.parse(read('.claude-plugin/plugin.json')) as { repository: string };
    const slug = manifest.repository.replace('https://github.com/', '');
    for (const path of [...READMES, 'docs/install.md']) {
      const commands = [...read(path).matchAll(/(?:marketplace add|git clone) (\S+)/g)].map((match) => match[1]);
      expect(commands.length, path).toBeGreaterThanOrEqual(2);
      for (const target of commands) expect([slug, manifest.repository], path).toContain(target);
    }
  });

  it('reports vulnerabilities privately and names no address', () => {
    const text = read('SECURITY.md');
    expect(text).toContain('private vulnerability reporting');
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[A-Za-z]{2,}/);
    expect(linksOf('SECURITY.md')).toContain('docs/security.md');
  });

  it('points a contributor at the development guide', () => {
    expect(linksOf('CONTRIBUTING.md')).toContain('docs/development.md');
  });

  it('links the references from the install and quickstart guides', () => {
    for (const guide of ['docs/install.md', 'docs/quickstart.md']) {
      expect(linksOf(guide), guide).toEqual(expect.arrayContaining(['hooks.md', 'data-model.md', 'ui-guide.md']));
    }
  });

  it('maps the documents from both READMEs', () => {
    const wanted = [
      ...[
        'install',
        'quickstart',
        'configuration',
        'cli',
        'operations',
        'troubleshooting',
        'mcp',
        'hooks',
        'architecture',
        'data-model',
        'instance-isolation',
        'ui-guide',
        'api',
        'security',
        'development',
        'testing',
        'adr-index',
      ].map((name) => `docs/${name}.md`),
      'CHANGELOG.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'LICENSE.txt',
    ];
    for (const path of READMES) expect(linksOf(path), path).toEqual(expect.arrayContaining(wanted));
  });
});

describe('the pictures of the READMEs', () => {
  const files = (): string[] => readdirSync(join(REPO, IMAGES)).map((name) => `${IMAGES}/${name}`);

  it('are three to five PNG files, 1440 px wide, small enough, and each one is shown', () => {
    const all = files();
    expect(all.length).toBeGreaterThanOrEqual(3);
    expect(all.length).toBeLessThanOrEqual(5);
    let total = 0;
    for (const path of all) {
      const bytes = readFileSync(join(REPO, path));
      expect(bytes.subarray(0, 8).toString('hex'), path).toBe('89504e470d0a1a0a');
      // the width is the first field of the IHDR chunk
      expect(bytes.readUInt32BE(16), path).toBe(1440);
      expect(statSync(join(REPO, path)).size, path).toBeLessThanOrEqual(400 * 1024);
      total += bytes.length;
    }
    expect(total).toBeLessThanOrEqual(2 * 1024 * 1024);
    const shown = new Set(READMES.flatMap(picturesOf));
    expect([...shown].sort()).toEqual([...all].sort());
  });

  it('are three in each README, one of them dark, and one Vietnamese in the Vietnamese README', () => {
    for (const path of READMES) {
      expect(picturesOf(path), path).toHaveLength(3);
      expect(
        picturesOf(path).filter((target) => target.includes('-dark')),
        path,
      ).toHaveLength(1);
    }
    expect(picturesOf('README.vi.md').filter((target) => target.includes('-vi'))).toHaveLength(1);
  });
});

describe('the changelog', () => {
  const section = (title: string): string => {
    const text = read('CHANGELOG.md');
    const start = text.indexOf(`\n## ${title}`);
    expect(start, title).toBeGreaterThanOrEqual(0);
    const end = text.indexOf('\n## ', start + 1);
    return text.slice(start, end < 0 ? undefined : end);
  };

  it('holds the 4.0.0 entry in the Keep a Changelog groups, with a migration note', () => {
    const entry = section('4.0.0');
    for (const group of ['Added', 'Changed', 'Removed', 'Fixed', 'Security', 'Migration']) {
      expect(entry).toContain(`\n### ${group}\n`);
    }
  });

  it('keeps a short line for every 2.0 release', () => {
    const earlier = section('Earlier versions');
    for (const version of ['2.0.0', '2.0.1', '2.0.2']) expect(earlier).toContain(version);
  });
});

/** The rows of the guarantees table: `| Id | Guarantee | Test ids | Files |`. */
function guarantees(): { id: string; tests: string[]; files: string[] }[] {
  const text = read('docs/testing.md');
  const start = text.indexOf('\n## Guarantees and the tests that prove them\n');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = text.indexOf('\n## ', start + 1);
  return text
    .slice(start, end)
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(2)
    .map((line) => {
      const [, id = '', , tests = '', files = ''] = line.split('|').map((cell) => cell.trim());
      return {
        id,
        tests: tests === '' ? [] : tests.split(',').map((token) => token.trim()),
        files: [...files.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ''),
      };
    });
}

describe('the guarantees table of docs/testing.md', () => {
  const numbered = (prefix: string, count: number, width: number): string[] =>
    Array.from({ length: count }, (_, index) => `${prefix}-${String(index + 1).padStart(width, '0')}`);

  it('has a row for every isolation and security guarantee', () => {
    const ids = guarantees().map((row) => row.id);
    expect(ids).toEqual(expect.arrayContaining([...numbered('ISO', 9, 1), ...numbered('SEC', 32, 2)]));
  });

  it('names files that exist, and test ids that those files hold', () => {
    const problems: string[] = [];
    for (const row of guarantees()) {
      if (row.files.length === 0) problems.push(`${row.id}: no file`);
      const missing = row.files.filter((file) => !existsSync(join(REPO, file)));
      problems.push(...missing.map((file) => `${row.id}: no file ${file}`));
      const sources = row.files.filter((file) => !missing.includes(file)).map(read);
      for (const test of row.tests) {
        const whole = new RegExp(`${test}(?![0-9A-Za-z])`);
        if (!sources.some((source) => whole.test(source))) problems.push(`${row.id}: ${test} is in none of its files`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('lists every test file of the isolation, resilience and security projects', () => {
    const listed = new Set(guarantees().flatMap((row) => row.files));
    const unlisted = ['isolation', 'resilience', 'security'].flatMap((project) =>
      readdirSync(join(REPO, 'runtime', 'tests', project))
        .filter((name) => name.endsWith('.test.ts'))
        .map((name) => `runtime/tests/${project}/${name}`)
        .filter((path) => !listed.has(path)),
    );
    expect(unlisted).toEqual([]);
  });
});
