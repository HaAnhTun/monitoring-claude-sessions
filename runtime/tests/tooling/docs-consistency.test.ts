// The documents stay consistent with the tree (design 07 sections 10 and 12.3): relative links of the READMEs, CLAUDE.md and
// `docs/*.md` resolve, every decision record that a tracked file cites exists, the two READMEs have the same sections and the
// documents of the rename and of its stages are there. `scripts/check-docs.mjs` holds the wider rules of the document set;
// this adds what it does not read: CLAUDE.md and the citations in sources.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, posix } from 'node:path';

import { skillFolder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { REPO, isBundle, readText, trackedFiles } from './tracked-files.ts';

const DECISIONS = 'docs/decisions';

/** Records that later documents and tests name: the rename and the stages that followed it. */
const RECORDS = ['0105', '0106', '0107', '0108', '0109', '0110', '0114', '0115'];

const DOCUMENTS = [
  'docs/security.md',
  'docs/migrating-from-session-monitor.md',
  'docs/attention.md',
  'docs/watching.md',
  `skills/${basename(skillFolder())}/reference/events-and-wait.md`,
];

/** Numbers a test invents for the throw-away tree it plants: the file and exactly the numbers it cites that have no record. */
const INVENTED: Readonly<Record<string, readonly string[]>> = {
  'runtime/tests/tooling/gen-docs.test.ts': ['0900', '0901'],
};

/** Lines outside fenced code blocks. */
function proseLines(text: string): string[] {
  let fence: string | null = null;
  return text.split(/\r?\n/).filter((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null) {
      if (mark === undefined) return true;
      fence = mark;
    } else if (mark?.startsWith(fence) === true && line.trim() === mark) fence = null;
    return false;
  });
}

const LINKS = [/\]\(\s*<?([^()\s<>]+)>?(?:\s+"[^"]*")?\s*\)/g, /^\s{0,3}\[[^\]^]+\]:\s*<?([^\s<>]+)/g];

/** The link targets of one document that name a file which is not there. */
export function brokenLinks(path: string, text: string, exists: (rel: string) => boolean): string[] {
  const broken: string[] = [];
  for (const line of proseLines(text)) {
    const plain = line.replace(/(`+).+?\1/g, ' ');
    for (const expression of LINKS) {
      for (const [, target = ''] of plain.matchAll(expression)) {
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
        const file = decodeURIComponent(target.replace(/[#?].*$/, ''));
        const rel = posix.join(posix.dirname(path), file).replace(/\/$/, '');
        if (rel.startsWith('..') || !exists(rel)) broken.push(`${path}: ${target}`);
      }
    }
  }
  return broken;
}

/** `ADR 0105`, `ADR-0041`, `ADRs 0107-0110 and 0114`, `decisions/0041`; a record number starts with 0, which no year does. */
const CITATION = /\bADRs?[\s-]+(0\d{3}(?:(?:\s*(?:,|and|to|-|\/)\s*)0\d{3})*)|decisions\/(0\d{3})/g;

export function citedRecords(text: string): string[] {
  return [...text.matchAll(CITATION)].flatMap(([, list, path]) => (list ?? path ?? '').match(/0\d{3}/g) ?? []);
}

const records = new Set(readdirSync(join(REPO, DECISIONS)).map((name) => name.slice(0, 4)));
const exists = (rel: string): boolean => existsSync(join(REPO, rel));
const read = (path: string): string => readFileSync(join(REPO, path), 'utf8');

/** The documents whose links are checked. */
const linked = trackedFiles().filter((path) => /^(?:README[^/]*\.md|CLAUDE\.md|docs\/[^/]+\.md)$/.test(path));

/** Every text a citation may stand in: the design notes are history and may name a record that was planned. */
const citing = trackedFiles().filter((path) => !isBundle(path) && !path.startsWith('docs/design/'));

describe('the documents (design 07 section 12.3)', () => {
  it('has no broken relative link in the READMEs, CLAUDE.md and docs/', () => {
    expect(linked).toContain('CLAUDE.md');
    expect(linked).toContain('README.vi.md');
    expect(linked).toContain('docs/security.md');
    expect(linked.flatMap((path) => brokenLinks(path, read(path), exists))).toEqual([]);
  });

  it('cites only decision records that exist', () => {
    const cited = new Set<string>();
    const missing = new Map<string, Set<string>>();
    for (const path of citing) {
      for (const number of citedRecords(readText(path) ?? '')) {
        cited.add(number);
        if (!records.has(number)) missing.set(path, (missing.get(path) ?? new Set()).add(number));
      }
    }
    // an entry of INVENTED that no longer matches fails here too
    expect(Object.fromEntries([...missing].map(([path, numbers]) => [path, [...numbers].sort()]))).toEqual(INVENTED);
    expect(RECORDS.filter((number) => !cited.has(number) || !records.has(number))).toEqual([]);
  });

  it('gives README.md and README.vi.md the same number of sections', () => {
    const sections = (path: string): number => proseLines(read(path)).filter((line) => line.startsWith('## ')).length;
    expect(sections('README.md')).toBeGreaterThan(0);
    expect(sections('README.vi.md')).toBe(sections('README.md'));
  });

  it('holds the documents of the rename and of the watching commands', () => {
    expect(DOCUMENTS.filter((path) => !exists(path))).toEqual([]);
  });

  it('flags a link to a missing file and leaves code, addresses and anchors alone', () => {
    const text = [
      '[a](missing.md) [b](there.md#x) [c](https://example.invalid/x.md) [d](#here) `[e](code.md)`',
      '```',
      '[f](fenced.md)',
      '```',
      '[g]: ../outside.md',
      '[h]: sub/gone.md',
    ].join('\n');
    expect(brokenLinks('docs/x.md', text, (rel) => rel === 'docs/there.md')).toEqual([
      'docs/x.md: missing.md',
      'docs/x.md: ../outside.md',
      'docs/x.md: sub/gone.md',
    ]);
  });

  it('reads every number of a citation and no year', () => {
    const cite = ['ADRs', '0107-0110 and 0114, 2026'].join(' ');
    expect(citedRecords(cite)).toEqual(['0107', '0110', '0114']);
    expect(citedRecords(['ADR', '0999'].join(' '))).toEqual(['0999']);
    expect(citedRecords(['ADR', '0999'].join('-'))).toEqual(['0999']);
    expect(citedRecords(['docs', 'decisions', '0041'].join('/'))).toEqual(['0041']);
  });
});
