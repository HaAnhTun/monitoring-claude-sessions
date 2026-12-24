// Finds personal data in the working tree and in every commit of every ref (ADR 0076 decision 2). It only reports: it never
// writes to the repository, rewrites history or deletes anything. Zero dependencies; `git` is the only program it starts.
//
// Usage: node scripts/scan-private-data.mjs [--tree] [--history] [--root <dir>] [--ref <ref>...] [--blocklist <file>]
//        [--known-ids-from <dir>] [--allow-identity <regex>...] [--strict] [--json] [--show]
// Default: --tree --history of the repository that holds this script.
//   --blocklist       private terms, one literal (any case) or `/regex/i` per line, `#` comments. Never printed or logged.
//                     UTF-8, or UTF-16 with a byte order mark; a line that does not decode as text is refused.
//                     A line that looks like `/text/` plus JavaScript flag letters is an expression: flags i, m, s, u, v;
//                     g changes nothing; d and y are refused. Any other line is a literal term.
//   --known-ids-from  a Claude `projects` folder: the session ids in its file and folder NAMES count as findings. No file
//                     in it is opened.
//   --show            prints the matched text. For the person who runs the scan only: never paste that output anywhere.
// Exit codes: 0 clean, 1 findings (review items too with --strict), 2 usage or input error, 3 `git` missing or failing,
// or not a repository.
//
// A finding is one value in one place. `commits` is the number of commits that add it (a moved or unchanged line is not
// added again; a line written while resolving a merge counts for the merge). A rename adds no line: the value stays in the
// finding of the name it was added under, and `treePath` names the file of the tree that has it now. Objects that no ref
// reaches are not scanned.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  createContentScanner,
  createGit,
  findGit,
  GitError,
  listRefs,
  scanFile,
  streamBlobs,
  streamLog,
} from './git-scan.mjs';
import { RUNTIME_ROOT } from './lib.mjs';
import {
  domainClass,
  findPrivate,
  isNoreplyIdentity,
  isPlaceholderUser,
  redact,
  REVIEW_RULES,
  UUID,
} from './private-patterns.mjs';

const SCHEMA = 'mcs.private-scan/1';
const RULES = [
  'email',
  'home-path',
  'secret',
  'blocklist',
  'known-session-id',
  'git-identity',
  'uuid-review',
  'drive-path-review',
];
const WALK_SKIP = new Set(['.git', 'node_modules', 'dist']);
const USAGE =
  'usage: node scripts/scan-private-data.mjs [--tree] [--history] [--root <dir>] [--ref <ref>...] [--blocklist <file>] ' +
  '[--known-ids-from <dir>] [--allow-identity <regex>...] [--strict] [--json] [--show]';

/** An error whose message was written here and holds no input value, so it is safe to print. */
class UsageError extends Error {}

// ---- arguments and private inputs -----------------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { tree: false, history: false, refs: [], allow: [], strict: false, json: false, show: false };
  const flags = { '--tree': 'tree', '--history': 'history', '--strict': 'strict', '--json': 'json', '--show': 'show' };
  const single = { '--root': 'root', '--blocklist': 'blocklist', '--known-ids-from': 'knownIds' };
  const many = { '--ref': 'refs', '--allow-identity': 'allow' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) throw new UsageError(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (Object.hasOwn(flags, arg)) options[flags[arg]] = true;
    else if (Object.hasOwn(single, arg)) options[single[arg]] = value();
    else if (Object.hasOwn(many, arg)) {
      options[many[arg]].push(value());
      while (argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) options[many[arg]].push(value());
    } else if (arg === '--help') options.help = true;
    // The argument itself is not repeated: it may be one of the private values.
    else throw new UsageError(`unknown argument number ${i + 1}\n${USAGE}`);
  }
  if (!options.tree && !options.history) options.tree = options.history = true;
  return options;
}

const escapeRegExp = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/**
 * UTF-16 by its byte order mark, else UTF-8; the decoder drops the mark. `>` and `Out-File` of Windows PowerShell 5.1 write
 * UTF-16.
 */
function decodeList(bytes) {
  const bom = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0;
  const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}

/** `[{ entry, expression }]`. The messages name a line number only, never the content or the path of the file. */
function readBlocklist(file) {
  let text;
  try {
    text = decodeList(readFileSync(file));
  } catch {
    throw new UsageError('cannot read the blocklist file');
  }
  const terms = [];
  for (const [index, raw] of text.split('\n').entries()) {
    // A term with NUL or U+FFFD matches nothing: the scan would report clean. Comments count too, they show it first.
    if (/[\0\uFFFD]/.test(raw)) {
      throw new UsageError(`the blocklist is not readable text on line ${index + 1}; save the file as UTF-8`);
    }
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const entry = `blocklist#${index + 1}`;
    // Every JavaScript flag letter, so a flagged expression is never searched as literal text and reported clean.
    const written = /^\/(.+)\/([dgimsuvy]*)$/.exec(line);
    const flags = written?.[2].replaceAll('g', '') ?? '';
    // `y` would search at the start of a text only; `d` has no meaning here.
    if (/[dy]/.test(flags)) {
      throw new UsageError(
        `the blocklist expression on line ${index + 1} has a flag that is not supported (use i, m, s, u or v; ` +
          'write a literal path without its first slash)',
      );
    }
    let expression;
    try {
      expression = written ? new RegExp(written[1], `g${flags}`) : new RegExp(escapeRegExp(line), 'giu');
    } catch {
      throw new UsageError(`the blocklist has an invalid regular expression on line ${index + 1}`);
    }
    if (new RegExp(expression.source, expression.flags.replace('g', '')).test('')) {
      throw new UsageError(`the blocklist expression on line ${index + 1} matches an empty text`);
    }
    terms.push({ entry, expression });
  }
  return terms;
}

/** The session ids in the file and folder names under `dir`. Only directory listings are read. */
function readKnownIds(dir) {
  const ids = new Set();
  const pending = [resolve(dir)];
  while (pending.length > 0) {
    const folder = pending.pop();
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      throw new UsageError('cannot list the folder given with --known-ids-from');
    }
    for (const entry of entries) {
      for (const [id] of entry.name.matchAll(UUID)) ids.add(id.toLowerCase());
      if (entry.isDirectory()) pending.push(join(folder, entry.name));
    }
  }
  return ids;
}

function compileAllowed(sources) {
  return sources.map((source, index) => {
    try {
      return new RegExp(source, 'i');
    } catch {
      throw new UsageError(`--allow-identity value number ${index + 1} is not a regular expression`);
    }
  });
}

// ---- matching and aggregation ---------------------------------------------------------------------------------------

function createCollector({ terms, knownIds, allowed }) {
  const findings = new Map();
  const treeValues = new Set();
  const identities = new Map();
  const words = new Set(); // names that must not show up in a path or a ref name either
  const commitsWithFindings = new Set();
  const renames = new Map(); // path -> the paths that a commit renamed to it

  const isAllowed = (address) => allowed.some((expression) => expression.test(address));

  const remember = (word) => {
    if (word.length >= 3 && !isPlaceholderUser(word)) words.add(word.toLowerCase());
  };

  function termHits(text) {
    const hits = [];
    for (const { entry, expression } of terms) {
      expression.lastIndex = 0;
      for (let match = expression.exec(text); match !== null; match = expression.exec(text)) {
        if (match[0] === '') {
          expression.lastIndex += 1;
          continue;
        }
        const end = match.index + match[0].length;
        hits.push({ rule: 'blocklist', entry, value: match[0].toLowerCase(), start: match.index, end });
      }
    }
    return hits;
  }

  function knownHits(text) {
    if (knownIds.size === 0) return [];
    return [...text.matchAll(UUID)]
      .filter(([id]) => knownIds.has(id.toLowerCase()))
      .map((match) => ({
        rule: 'known-session-id',
        value: match[0].toLowerCase(),
        start: match.index,
        end: match.index + match[0].length,
      }));
  }

  function hitsOf(text) {
    const known = knownHits(text);
    const generic = findPrivate(text).filter((hit) => {
      if (hit.rule === 'email') return !isAllowed(hit.value);
      return hit.rule !== 'uuid-review' || !knownIds.has(hit.value);
    });
    return [...generic, ...known, ...termHits(text)];
  }

  /** `where`: `{ source, path?, ref?, line?, index?, sha?, tree? }`. `index` numbers the commits, oldest first. */
  function add(hit, text, where) {
    const { source, path = null, ref = null, line = null, index, sha = null, tree = false } = where;
    const valueKey = `${hit.rule}\0${hit.entry ?? ''}\0${hit.value}`;
    if (tree) treeValues.add(valueKey);
    const key = `${valueKey}\0${source}\0${path ?? ref ?? ''}`;
    let finding = findings.get(key);
    if (finding === undefined) {
      finding = {
        rule: hit.rule,
        entry: hit.entry,
        valueKey,
        source,
        path,
        ref,
        line: null,
        treeLine: null,
        commits: 0,
        first: null,
        firstIndex: Infinity,
        lastIndex: -1,
        match: hit.match ?? text.slice(hit.start, hit.end),
        inHistory: false,
        inTree: false,
      };
      findings.set(key, finding);
    }
    if (tree) {
      finding.inTree = true;
      finding.treeLine ??= line;
      return;
    }
    finding.inHistory = true;
    if (index === undefined) {
      finding.first ??= sha;
      return;
    }
    commitsWithFindings.add(index);
    if (index !== finding.lastIndex) {
      finding.commits += 1;
      finding.lastIndex = index;
    }
    if (index < finding.firstIndex) {
      finding.firstIndex = index;
      finding.first = sha;
      finding.line = line;
    }
  }

  function renamed(from, to) {
    if (!renames.has(to)) renames.set(to, new Set());
    renames.get(to).add(from);
  }

  /** The history finding that first added this value under an earlier name of `path`, or undefined. */
  function originOf(valueKey, path) {
    const names = new Set([path]);
    let origin;
    // A set visits what is added while it is iterated: the whole chain, each name once.
    for (const name of names) {
      for (const from of renames.get(name) ?? []) {
        if (names.has(from)) continue;
        names.add(from);
        const found = findings.get(`${valueKey}\0content\0${from}`);
        if (found?.inHistory && (origin === undefined || found.firstIndex < origin.firstIndex)) origin = found;
      }
    }
    return origin;
  }

  /**
   * After the history: a value the tree has under a name that no commit added it to joins the finding of its earlier name.
   * When the tree has it under that name too, both rows stay and share the first commit.
   */
  function mergeRenamed() {
    for (const [key, finding] of findings) {
      if (finding.source !== 'content' || finding.inHistory) continue;
      const origin = originOf(finding.valueKey, finding.path);
      if (origin === undefined) continue;
      if (origin.inTree) {
        finding.first = origin.first;
      } else {
        origin.inTree = true;
        origin.treeLine = finding.treeLine;
        origin.treePath = finding.path;
        findings.delete(key);
      }
    }
  }

  function scanText(text, where, skip) {
    for (const hit of hitsOf(text)) {
      if (hit.rule === skip) continue;
      // A drive folder is left out: `scripts` or `skills` would blank ordinary repository paths.
      if (hit.name !== undefined) remember(hit.name);
      add(hit, text, where);
    }
  }

  /** An author, committer or tagger. `commit` is its index, or undefined for a tagger. */
  function identity(name, email, where) {
    const address = email.toLowerCase();
    let known = identities.get(address);
    if (known === undefined) {
      const finding = !isNoreplyIdentity(address) && !isAllowed(address);
      known = { email, names: new Set(), commits: 0, tags: 0, lastIndex: -1, finding };
      identities.set(address, known);
    }
    known.names.add(name);
    if (where.index === undefined) {
      if (where.source === 'tagger') known.tags += 1;
    } else if (known.lastIndex !== where.index) {
      known.commits += 1;
      known.lastIndex = where.index;
    }
    const at = { ...where, source: 'identity' };
    if (known.finding) {
      remember(name);
      remember(address.split('@')[0]);
      add({ rule: 'git-identity', value: address, match: email }, email, at);
    }
    scanText(name, at);
    scanText(email, at, 'email'); // the address itself is judged by the identity rule
  }

  let wordExpression; // one expression for all the words, built once, when the scan is over

  /** `text` without anything a rule would report and without the names seen elsewhere. */
  function sanitize(text) {
    const spans = [...findPrivate(text), ...knownHits(text), ...termHits(text)];
    if (words.size > 0) {
      wordExpression ??= new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${[...words].map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`,
        'giu',
      );
      for (const match of text.matchAll(wordExpression)) {
        spans.push({ start: match.index, end: match.index + match[0].length });
      }
    }
    return redact(text, spans);
  }

  return { findings, treeValues, identities, commitsWithFindings, scanText, identity, sanitize, renamed, mergeRenamed };
}

// ---- the tree -------------------------------------------------------------------------------------------------------

function walk(root) {
  const files = [];
  const pending = [''];
  while (pending.length > 0) {
    const folder = pending.pop();
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      if (WALK_SKIP.has(entry.name)) continue;
      const rel = folder === '' ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) pending.push(rel);
      else files.push(rel);
    }
  }
  return files.sort();
}

function scanTree(root, files, collector, stats, binary) {
  for (const path of files) {
    const file = join(root, path);
    try {
      const info = lstatSync(file);
      if (info.isDirectory()) continue; // a submodule
      collector.scanText(path, { source: 'path', path, tree: true });
      stats.treeFiles += 1;
      const onLine = (text, line) => collector.scanText(text, { source: 'content', path, line, tree: true });
      // A link is published as its target text; it is never followed.
      if (info.isSymbolicLink()) onLine(readlinkSync(file), 1);
      else if (!scanFile(file, onLine)) binary.add(path);
    } catch (error) {
      if (error?.code !== 'ENOENT') stats.unreadable += 1; // ENOENT: listed by git, deleted from the folder
    }
  }
}

// ---- the history ----------------------------------------------------------------------------------------------------

function resolveRefs(git, wanted) {
  const revs = [];
  const names = [];
  for (const [index, ref] of wanted.entries()) {
    const found = git.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (found.status !== 0) throw new UsageError(`--ref value number ${index + 1} names no commit`);
    revs.push(found.stdout.trim());
    const name = git.run(['rev-parse', '--symbolic-full-name', ref]);
    if (name.status === 0 && name.stdout.trim().startsWith('refs/')) names.push(name.stdout.trim());
  }
  return { revs, names };
}

async function scanHistory(git, wanted, collector, stats, binary) {
  const selected = wanted.length > 0 ? resolveRefs(git, wanted) : null;
  let refs = [];
  if (selected === null) refs = listRefs(git);
  else if (selected.names.length > 0) refs = listRefs(git, selected.names);

  let current = null;
  const blobs = new Map(); // blob -> the changes that show it without content
  const use = (oid, at) => {
    if (!blobs.has(oid)) blobs.set(oid, []);
    blobs.get(oid).push(at);
  };

  await streamLog(git, selected === null ? null : selected.revs, {
    commit(commit) {
      current = { index: stats.commits, sha: commit.sha.slice(0, 8) };
      stats.commits += 1;
      collector.identity(commit.authorName, commit.authorEmail, { ...current, source: 'author' });
      collector.identity(commit.committerName, commit.committerEmail, { ...current, source: 'committer' });
    },
    message: (text, line) => collector.scanText(text, { ...current, source: 'commit-message', line }),
    path: (path) => collector.scanText(path, { ...current, source: 'path', path }),
    renamed: (from, to) => collector.renamed(from, to),
    added: (path, text, line) => collector.scanText(text, { ...current, source: 'content', path, line }),
    binary(oid, path) {
      if (!/^0+$/.test(oid)) use(oid, { ...current, path });
    },
  });

  for (const ref of refs) {
    const sha = ref.target.slice(0, 8);
    const at = { ref: ref.name, sha };
    collector.scanText(ref.name, { ...at, source: 'ref-name' });
    if (ref.type === 'tag') {
      if (ref.taggerEmail !== '' || ref.tagger !== '') {
        collector.identity(ref.tagger, ref.taggerEmail, { ...at, source: 'tagger' });
      }
      for (const [index, text] of ref.message.split(/\r?\n/).entries()) {
        collector.scanText(text, { ...at, source: 'tag-message', line: index + 1 });
      }
    }
    if (ref.targetType === 'blob') use(ref.target, { ref: ref.name, sha, path: null });
    if (ref.targetType === 'tree') stats.unscannedTreeRefs += 1;
  }

  await streamBlobs(git, [...blobs.keys()], (oid) => {
    const uses = blobs.get(oid);
    const scanner = createContentScanner((text, line) => {
      for (const at of uses) collector.scanText(text, { ...at, source: 'content', line });
    });
    return {
      write: (chunk) => scanner.write(chunk),
      end: () => {
        if (!scanner.end()) for (const at of uses) binary.add(at.path ?? at.ref);
      },
    };
  });
  collector.mergeRenamed();
  return refs.map((ref) => ref.name).sort();
}

// ---- report ---------------------------------------------------------------------------------------------------------

const identityId = (email) => createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 8);

function buildReport(options, collector, refs, stats) {
  const clean = (text) =>
    text === null ? null : (options.show ? text : collector.sanitize(text)).replace(/\p{Cc}/gu, '?');
  const findings = [...collector.findings.values()]
    .filter((finding) => finding.inHistory || (options.tree && finding.inTree))
    .map((finding) => ({
      rule: finding.rule,
      severity: REVIEW_RULES.has(finding.rule) ? 'review' : 'finding',
      ...(finding.entry === undefined ? {} : { entry: finding.entry }),
      source: finding.source,
      path: clean(finding.path),
      ref: clean(finding.ref),
      line: finding.source === 'path' ? null : (finding.line ?? finding.treeLine),
      treeLine: finding.source === 'path' ? null : finding.treeLine,
      commits: finding.commits,
      firstCommit: finding.first,
      inTree: collector.treeValues.has(finding.valueKey),
      ...(finding.treePath === undefined ? {} : { treePath: clean(finding.treePath) }),
      ...(finding.rule === 'git-identity' ? { identity: identityId(finding.match) } : {}),
      ...(options.show ? { match: finding.match.replace(/\p{Cc}/gu, '?') } : {}),
    }))
    .sort(
      (a, b) =>
        a.severity.localeCompare(b.severity) ||
        RULES.indexOf(a.rule) - RULES.indexOf(b.rule) ||
        String(a.path ?? a.ref).localeCompare(String(b.path ?? b.ref)) ||
        (a.line ?? 0) - (b.line ?? 0),
    );

  const identities = [...collector.identities.values()]
    .map((identity) => ({
      id: identityId(identity.email),
      domainClass: domainClass(identity.email),
      commits: identity.commits,
      tags: identity.tags,
      finding: identity.finding,
      ...(options.show ? { email: identity.email, names: [...identity.names].sort() } : {}),
    }))
    .sort((a, b) => b.commits - a.commits || a.id.localeCompare(b.id));

  return {
    schema: SCHEMA,
    modes: [...(options.tree ? ['tree'] : []), ...(options.history ? ['history'] : [])],
    counts: Object.fromEntries(RULES.map((rule) => [rule, findings.filter((f) => f.rule === rule).length])),
    findings,
    identities,
    refs: refs.map(clean),
    stats,
  };
}

const cell = (value) => String(value ?? '-').replaceAll('|', '\\|');
const row = (...values) => `| ${values.map(cell).join(' | ')} |`;

function place(finding) {
  if (finding.source === 'content') {
    const now = finding.treePath === undefined ? '' : ` (now ${finding.treePath})`;
    return `${finding.path ?? finding.ref}${now}`;
  }
  if (finding.source === 'path') return `file name: ${finding.path}`;
  if (finding.source === 'identity') return finding.identity ? `identity ${finding.identity}` : 'identity';
  return finding.ref === null ? finding.source : `${finding.source}: ${finding.ref}`;
}

function formatTable(report, show) {
  const { stats, findings } = report;
  const review = findings.filter((finding) => finding.severity === 'review').length;
  const lines = [
    `scan-private-data (${report.modes.join(' + ')}): ${findings.length - review} findings, ${review} review items`,
    `commits: ${stats.commits} (${stats.commitsWithFindings} with findings), tree files: ${stats.treeFiles}, ` +
      `binary files not scanned: ${stats.binarySkipped}, refs: ${report.refs.length}`,
  ];
  if (report.refs.length > 0) lines.push(`refs: ${report.refs.join(', ')}`);
  if (stats.unreadable > 0) lines.push(`WARNING: ${stats.unreadable} files could not be read`);
  if (stats.unscannedTreeRefs > 0) lines.push(`WARNING: ${stats.unscannedTreeRefs} refs point to a tree: not scanned`);
  if (stats.shallow) lines.push('WARNING: shallow clone, the older history is not here and was not scanned');

  if (findings.length > 0) {
    lines.push('', row('rule', 'count'), '|---|---|');
    for (const rule of RULES) if (report.counts[rule] > 0) lines.push(row(rule, report.counts[rule]));
    const extra = show ? ['match'] : [];
    lines.push('', row('rule', 'where', 'line', 'commits', 'first commit', 'in tree', ...extra));
    lines.push(`|${'---|'.repeat(6 + extra.length)}`);
    for (const finding of findings) {
      lines.push(
        row(
          finding.entry ?? finding.rule,
          place(finding),
          finding.treeLine ?? finding.line,
          finding.commits,
          finding.firstCommit,
          finding.inTree ? 'yes' : 'no',
          ...(show ? [finding.match] : []),
        ),
      );
    }
  }
  if (report.identities.length > 0) {
    const extra = show ? ['address'] : [];
    lines.push('', row('identity', 'domain', 'commits', 'tags', 'result', ...extra));
    lines.push(`|${'---|'.repeat(5 + extra.length)}`);
    for (const identity of report.identities) {
      const result = identity.finding ? 'finding' : 'pass';
      const shown = show ? [identity.email] : [];
      lines.push(row(identity.id, identity.domainClass, identity.commits, identity.tags, result, ...shown));
    }
  }
  return `${lines.join('\n')}\n`;
}

// ---- main -----------------------------------------------------------------------------------------------------------

async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const inputs = {
    terms: options.blocklist === undefined ? [] : readBlocklist(options.blocklist),
    knownIds: options.knownIds === undefined ? new Set() : readKnownIds(options.knownIds),
    allowed: compileAllowed(options.allow),
  };

  let root;
  try {
    root = realpathSync(resolve(options.root ?? join(RUNTIME_ROOT, '..')));
    if (!lstatSync(root).isDirectory()) throw new UsageError('not a folder');
  } catch {
    throw new UsageError('--root is not a folder that can be read');
  }

  const program = findGit(root);
  const git = program === null ? null : createGit(program, root);
  const probe = git?.run(['rev-parse', '--is-bare-repository', '--is-shallow-repository']);
  const repository = probe?.status === 0;
  if (options.history && !repository) {
    throw new GitError(git === null ? 'git was not found on PATH' : 'the history needs a git repository');
  }
  const [bare, shallow] = repository ? probe.stdout.split('\n').map((line) => line === 'true') : [false, false];

  const collector = createCollector(inputs);
  const stats = { commits: 0, commitsWithFindings: 0, treeFiles: 0, binarySkipped: 0, unreadable: 0 };
  Object.assign(stats, { unscannedTreeRefs: 0, shallow });
  const binary = new Set();

  // The tree is read in history mode too, to say whether it still has each value.
  if (!bare) {
    // git lists the files only when the folder is the top of its work tree; anything else is walked as it is.
    const top = repository && git.run(['rev-parse', '--show-prefix']);
    const listed = top && top.status === 0 && top.stdout.trim() === '';
    const files = listed ? [...new Set(git.output(['ls-files', '-z']).split('\0').filter(Boolean))] : walk(root);
    scanTree(root, files, collector, stats, binary);
  }
  const refs = options.history ? await scanHistory(git, options.refs, collector, stats, binary) : [];
  stats.commitsWithFindings = collector.commitsWithFindings.size;
  stats.binarySkipped = binary.size;

  const report = buildReport(options, collector, refs, stats);
  if (options.show) {
    process.stderr.write('scan-private-data: --show prints private values; do not copy this output anywhere\n');
  }
  process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatTable(report, options.show));

  if (report.findings.some((finding) => finding.severity === 'finding' || options.strict)) return 1;
  return stats.unreadable > 0 ? 2 : 0;
}

/** Messages of other errors may quote input, a path or a ref name: only their kind is printed. */
function fail(error) {
  if (error instanceof UsageError || error instanceof GitError) {
    process.stderr.write(`scan-private-data: ${error.message}\n`);
    process.exitCode = error instanceof GitError ? 3 : 2;
  } else {
    process.stderr.write(`scan-private-data: internal error (${error?.code ?? error?.name ?? 'unknown'})\n`);
    process.exitCode = 2;
  }
}

process.on('uncaughtException', (error) => {
  fail(error);
  process.exit();
});
process.stdout.on('error', () => {
  // a reader that closed the pipe early does not change the result
});
await main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, fail);
