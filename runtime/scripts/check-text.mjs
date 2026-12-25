// The text gate of `npm run ci` (ADR 0076 decision 2): no personal data and no Vietnamese text in the repository, outside the
// paths that `runtime/scripts/check-text.allow` names with a reason. The patterns are those of private-patterns.mjs, shared
// with the history scanner. It reads only; `git`, when the folder is a work tree, only lists the files.
//
// Usage: node scripts/check-text.mjs [--root <dir>] [--json]
// Rules: email, home-path, secret, long-hex, vietnamese. `uuid-review` and `drive-path-review` are review items: counted, listed
// with --json, and they do not fail.
// A report shows no user name or address local part that a rule found: on its own line and path it is blanked wherever it
// stands, on any other one as a whole word (as scan-private-data does; not a short or placeholder name, nor one that only
// allowed values hold).
// Allow file, one entry per line, `#` comments: `<rule> <path>[:<line>] <reason>`. `*` stands for one path segment (or a part
// of one), `**` for any number of them. A `secret` entry names its line. An entry that allows nothing fails the run.
// Exit codes: 0 clean, 1 a finding or an unused entry, 2 usage or input error.
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createGit, findGit, scanFile } from './git-scan.mjs';
import { RUNTIME_ROOT } from './lib.mjs';
import {
  findLongHex,
  findPrivate,
  findVietnamese,
  isPlaceholderUser,
  redact,
  REVIEW_RULES,
} from './private-patterns.mjs';

const SCHEMA = 'mcs.check-text/1';
const ALLOW_FILE = 'runtime/scripts/check-text.allow';
const ALLOW_RULES = new Set(['email', 'home-path', 'secret', 'long-hex', 'vietnamese']);
/** Never read, at any depth: the repository of git, installed packages and build output. */
const NEVER = new Set(['.git', 'node_modules', 'dist']);
/** Also left out of a plain walk, where there is no git to say what it ignores. */
const IGNORED_IN_WALK = new Set(['.dev', 'coverage', 'test-results', 'playwright-report']);
const CONTEXT = 30; // characters of the line shown on each side of a finding
/** The longest name that a rule takes, and the character that shows where a word ends. */
const NAME_REACH = 65;
const USAGE = 'usage: node scripts/check-text.mjs [--root <dir>] [--json]';

/** A message written here, safe to print. */
class UsageError extends Error {}

// ---- the files ------------------------------------------------------------------------------------------------------

/** Every file below `root` outside `NEVER`, sorted, with forward slashes. */
function walk(root) {
  const files = [];
  const pending = [''];
  while (pending.length > 0) {
    const folder = pending.pop();
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      if (NEVER.has(entry.name) || IGNORED_IN_WALK.has(entry.name)) continue;
      const rel = folder === '' ? entry.name : `${folder}/${entry.name}`;
      // The build stamp at the runtime root is ignored by git; the one inside the bundle is committed.
      if (rel === 'runtime/.mcs-build.json') continue;
      if (entry.isDirectory()) pending.push(rel);
      else files.push(rel);
    }
  }
  return files.sort();
}

/** The tracked files and the untracked ones that git does not ignore; a plain walk when `root` is not the top of a work tree. */
function listFiles(root) {
  const program = findGit(root);
  if (program !== null) {
    const git = createGit(program, root);
    const top = git.run(['rev-parse', '--show-prefix']);
    if (top.status === 0 && top.stdout.trim() === '') {
      const names = git.output(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0');
      return [...new Set(names)]
        .filter((name) => name !== '' && !name.split('/').some((part) => NEVER.has(part)))
        .sort();
    }
  }
  return walk(root);
}

// ---- the allow file -------------------------------------------------------------------------------------------------

function globExpression(glob) {
  const source = glob
    .split(/(\*\*|\*)/)
    .map((part) => {
      if (part === '**') return '.*';
      return part === '*' ? '[^/]*' : part.replace(/[\\^$.+?()[\]{}|]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`);
}

/** `[{ line, rule, path, at, expression, used }]`. */
function readAllow(root) {
  let text;
  try {
    text = readFileSync(join(root, ALLOW_FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new UsageError(`cannot read ${ALLOW_FILE}`);
  }
  const entries = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const bad = (why) => new UsageError(`${ALLOW_FILE} line ${index + 1}: ${why}`);
    const [rule, target, ...reason] = line.split(/\s+/);
    if (!ALLOW_RULES.has(rule)) throw bad(`the rule must be one of ${[...ALLOW_RULES].join(', ')}`);
    if (target === undefined || reason.length === 0) throw bad('an entry is `<rule> <path>[:<line>] <reason>`');
    const [, path, at] = /^(.*?)(?::(\d+))?$/.exec(target);
    if (path.split('/').every((part) => part === '*' || part === '**')) throw bad('the path allows every file');
    if (rule === 'secret' && at === undefined) throw bad('a secret entry names its line: <path>:<line>');
    const pinned = at === undefined ? null : Number(at);
    entries.push({ line: index + 1, rule, path: target, at: pinned, expression: globExpression(path), used: false });
  }
  return entries;
}

// ---- matching -------------------------------------------------------------------------------------------------------

/** Every hit of the rules, without one that lies inside another of the same rule (two spellings of one home path). */
function hitsOf(text) {
  const hits = [...findPrivate(text), ...findLongHex(text), ...findVietnamese(text)];
  const reach = new Map(); // rule -> where its last kept hit ends
  const kept = new Set();
  for (const hit of [...hits].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (hit.end <= (reach.get(hit.rule) ?? 0)) continue;
    reach.set(hit.rule, hit.end);
    kept.add(hit);
  }
  return hits.filter((hit) => kept.has(hit));
}

/** The user names and address local parts of `hits`: a report must not show one anywhere else either. */
const namesOf = (hits) => new Set(hits.flatMap((hit) => hit.name ?? []));

/** `names` as alternatives, the longest first: a name inside another one would leave its rest. */
const alternation = (names) =>
  [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
    .join('|');

/** Finds `names` wherever they stand, without case; the lookahead also finds overlapping places. Null without a name. */
const anywhere = (names) => (names.size === 0 ? null : new RegExp(`(?=(${alternation(names)}))`, 'giu'));

/** For names that another line or file gave: whole words, and none so short or common that it would blank plain text. */
function asWords(names) {
  const words = new Set([...names].filter((name) => name.length >= 3 && !isPlaceholderUser(name)));
  if (words.size === 0) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])(?=(${alternation(words)})(?![\\p{L}\\p{N}]))`, 'giu');
}

/** A span for every place where `expression` (of `anywhere` or `asWords`) finds a name in `text`. */
function nameSpans(text, expression) {
  if (expression === null) return [];
  return Array.from(text.matchAll(expression), (match) => ({ start: match.index, end: match.index + match[1].length }));
}

/**
 * What the excerpt of a hit is made from, kept until every name of the tree is known: the window, the text around it that
 * a name reaching into the window can take, and the spans of the line that touch it.
 */
function keptOf(text, hit, spans) {
  const from = Math.max(0, hit.start - CONTEXT);
  const to = Math.min(text.length, hit.end + CONTEXT);
  const start = Math.max(0, from - NAME_REACH);
  return {
    around: text.slice(start, to + NAME_REACH),
    from: from - start,
    to: to - start,
    spans: spans
      .filter((span) => span.end > from && span.start < to)
      .map((span) => ({ start: span.start - start, end: span.end - start })),
  };
}

/** The text around a hit with every private value blanked, also one that the window would cut in two. */
function excerptOf({ around, from, to, spans }, words) {
  const inside = [...spans, ...nameSpans(around, words)]
    .filter((span) => span.end > from && span.start < to)
    .map((span) => ({ start: Math.max(span.start, from) - from, end: Math.min(span.end, to) - from }));
  return redact(around.slice(from, to), inside)
    .replace(/\p{Cc}/gu, ' ')
    .trim();
}

/** A path as it may be shown: its own private parts blanked, the names of the finding's line, and those found elsewhere. */
function shownPath(path, words, lineNames = []) {
  const own = [...findPrivate(path), ...findLongHex(path)];
  const near = anywhere(new Set([...namesOf(own), ...lineNames]));
  const spans = [...own, ...nameSpans(path, near), ...nameSpans(path, words)];
  return redact(path, spans).replace(/\p{Cc}/gu, '?');
}

/**
 * Reads the tree under `root`: `{ schema, files, findings, unused, allowed }`. A finding holds `rule`, `severity`, `path`,
 * `line` (0 for the path itself), `column` and, unless it is a review item, `excerpt`; never the matched value.
 */
export function checkTree(root) {
  const allow = readAllow(root);
  const found = []; // findings as they are read; what they show is made at the end
  const seen = new Set(); // the names of every hit in the tree that no allow entry accepts
  let files = 0;
  let allowed = 0;

  const judge = (text, path, line, offset) => {
    const hits = hitsOf(text);
    if (hits.length === 0) return;
    const names = namesOf(hits);
    const spans = [...hits.filter((hit) => hit.rule !== 'vietnamese'), ...nameSpans(text, anywhere(names))];
    for (const hit of hits) {
      const covering = allow.filter(
        (entry) => entry.rule === hit.rule && (entry.at === null || entry.at === line) && entry.expression.test(path),
      );
      if (covering.length > 0) {
        for (const entry of covering) entry.used = true;
        allowed += 1;
        continue;
      }
      if (hit.name !== undefined) seen.add(hit.name);
      const review = REVIEW_RULES.has(hit.rule);
      found.push({
        rule: hit.rule,
        severity: review ? 'review' : 'finding',
        path,
        line,
        column: offset + hit.start + 1,
        names,
        kept: review ? null : keptOf(text, hit, spans),
      });
    }
  };

  for (const path of listFiles(root)) {
    const file = join(root, path);
    let info;
    try {
      info = lstatSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') continue; // listed by git, deleted from the folder
      throw new UsageError(`cannot read ${shownPath(path, asWords(seen))}`);
    }
    if (info.isDirectory()) continue; // a submodule
    files += 1;
    judge(path, path, 0, 0);
    // A line that is too long for one piece arrives in several, all with its number: the columns go on.
    let last = 0;
    let offset = 0;
    let length = 0;
    const onLine = (text, line) => {
      offset = line === last ? offset + length : 0;
      last = line;
      length = text.length;
      judge(text, path, line, offset);
    };
    try {
      // A link is published as its target text; it is never followed. A binary file gives no line.
      if (info.isSymbolicLink()) onLine(readlinkSync(file), 1);
      else scanFile(file, onLine);
    } catch {
      throw new UsageError(`cannot read ${shownPath(path, asWords(seen))}`);
    }
  }

  const words = asWords(seen);
  const findings = found.map(({ path, names, kept, ...finding }) => ({
    rule: finding.rule,
    severity: finding.severity,
    path: shownPath(path, words, names),
    line: finding.line,
    column: finding.column,
    ...(kept === null ? {} : { excerpt: excerptOf(kept, words) }),
  }));
  const unused = allow
    .filter((entry) => !entry.used)
    .map(({ line, rule, path }) => ({ line, rule, path: shownPath(path, words) }));
  return { schema: SCHEMA, files, findings, unused, allowed };
}

// ---- command line ---------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { root: join(RUNTIME_ROOT, '..'), json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') options.json = true;
    else if (argv[i] === '--root' && argv[i + 1] !== undefined) options.root = argv[++i];
    else throw new UsageError(USAGE);
  }
  try {
    options.root = realpathSync(resolve(options.root));
    if (!lstatSync(options.root).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new UsageError('--root is not a folder that can be read');
  }
  return options;
}

function formatText(report) {
  const failing = report.findings.filter((finding) => finding.severity === 'finding');
  const lines = failing.map((f) => `${f.path}:${f.line}:${f.column} ${f.rule} ${f.excerpt}`);
  for (const entry of report.unused) {
    lines.push(`${ALLOW_FILE}:${entry.line} unused allow entry (${entry.rule} ${entry.path})`);
  }
  lines.push(
    `check-text: ${failing.length} findings, ${report.unused.length} unused allow entries, ` +
      `${report.findings.length - failing.length} review items (--json lists them), ${report.files} files`,
  );
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const options = parseArgs(argv);
  const report = checkTree(options.root);
  process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatText(report));
  return report.unused.length > 0 || report.findings.some((f) => f.severity === 'finding') ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    // Other messages may quote a path or a value: only their kind is printed.
    const message = error instanceof UsageError ? error.message : `internal error (${error.code ?? error.name})`;
    process.stderr.write(`check-text: ${message}\n`);
    process.exitCode = 2;
  }
}
