// Read-only access to a repository and to file content for scan-private-data.mjs. `git` is the only program ever started: it is
// taken from an absolute folder of PATH outside the scanned folder, and everything a repository could make git execute
// (external diff, textconv, fsmonitor, hooks, signature programs) is switched off. No command here writes.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

/** A git command failed. The message names the command only: git's own text may hold paths and ref names. */
export class GitError extends Error {}

const BINARY_PROBE = 8000; // the rule of git: a NUL byte in the first 8000 bytes
const MAX_SEGMENT = 4 * 1024 * 1024; // a longer line is cut at a delimiter, so memory stays bounded

function inside(folder, root) {
  const rel = relative(root, folder);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/** Absolute path of the `git` program, or null. Relative PATH entries and entries inside `root` are never used. */
export function findGit(root, env = process.env) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const entry of (key === undefined ? '' : (env[key] ?? '')).split(delimiter)) {
    const folder = entry.replace(/^"|"$/g, '');
    if (!isAbsolute(folder) || inside(resolve(folder), root)) continue;
    const file = join(folder, name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      if (inside(realpathSync(file), root)) continue;
      return file;
    } catch {
      // not there, or not executable
    }
  }
  return null;
}

/** Variables of a surrounding git process (a hook) would point the commands at another repository. */
function childEnv() {
  const dropped = new Set([
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_COMMON_DIR',
    'GIT_NAMESPACE',
    'GIT_EXTERNAL_DIFF',
    'GIT_DIFF_OPTS',
  ]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !dropped.has(name)));
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

const SAFE_CONFIG = [
  'core.fsmonitor=false',
  'core.hooksPath=/dev/null',
  'core.quotePath=false',
  'log.showSignature=false',
  'log.showRoot=true',
  'diff.noprefix=false',
  'diff.mnemonicPrefix=false',
  'diff.relative=false',
  'i18n.logOutputEncoding=UTF-8',
];

export function createGit(program, root) {
  const prefix = ['-C', root, '--no-pager', '--no-replace-objects', ...SAFE_CONFIG.flatMap((entry) => ['-c', entry])];
  const env = childEnv();

  /** `{ status, stdout }` of a short command. */
  function run(args) {
    const result = spawnSync(program, [...prefix, ...args], {
      env,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.error) throw new GitError(`git ${args[0]} could not run (${result.error.code ?? 'error'})`);
    return { status: result.status, stdout: result.stdout };
  }

  function output(args) {
    const result = run(args);
    if (result.status !== 0) throw new GitError(`git ${args[0]} failed (exit ${result.status})`);
    return result.stdout;
  }

  /** Runs a long command and hands its standard output to `onData` piece by piece. */
  function stream(args, onData, input) {
    return new Promise((resolvePromise, reject) => {
      const child = spawn(program, [...prefix, ...args], {
        env,
        windowsHide: true,
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
      });
      child.on('error', (error) => reject(new GitError(`git ${args[0]} could not run (${error.code ?? 'error'})`)));
      child.stdout.on('data', (chunk) => {
        try {
          onData(chunk);
        } catch (error) {
          child.kill();
          reject(error);
        }
      });
      child.on('close', (code) => {
        if (code === 0) resolvePromise();
        else reject(new GitError(`git ${args[0]} failed (exit ${code})`));
      });
      if (input !== undefined) {
        child.stdin.on('error', () => {
          // the exit code reports the failure
        });
        child.stdin.end(input);
      }
    });
  }

  return { run, output, stream };
}

/**
 * Splits pieces of text into lines. `onLine(line, continued)`: `continued` is true for the next piece of a line that was too
 * long to hold in memory.
 */
function createLineSplitter(onLine) {
  let parts = [];
  let length = 0;
  let continued = false;
  const emit = (line, more) => {
    onLine(line, continued);
    continued = more;
  };
  const cut = () => {
    const text = parts.join('');
    let at = text.length;
    for (let i = text.length - 1; i > text.length - 64 * 1024; i -= 1) {
      if (' \t"\',;(){}<>'.includes(text[i])) {
        at = i + 1;
        break;
      }
    }
    emit(text.slice(0, at), true);
    parts = [text.slice(at)];
    length = parts[0].length;
  };
  return {
    push(text) {
      let from = 0;
      for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', from)) {
        const tail = text.slice(from, end);
        emit(parts.length === 0 ? tail : parts.join('') + tail, false);
        parts = [];
        length = 0;
        from = end + 1;
      }
      if (from < text.length) {
        parts.push(text.slice(from));
        length += text.length - from;
        if (length > MAX_SEGMENT) cut();
      }
    },
    end() {
      if (parts.length > 0) emit(parts.join(''), false);
      parts = [];
      length = 0;
    },
  };
}

/**
 * Takes the bytes of one file and calls `onLine(line, number)` for its text lines. UTF-16 with a byte order mark is decoded;
 * other content with a NUL byte at the start is binary: `end()` then returns false and no line was reported.
 */
export function createContentScanner(onLine) {
  let head = [];
  let headLength = 0;
  let decoder = null;
  let binary = false;
  let number = 1;
  const splitter = createLineSplitter((line, continued) => {
    if (!continued) onLine(line.replace(/\r$/, ''), number++);
    else onLine(line.replace(/\r$/, ''), number - 1);
  });

  const start = () => {
    const first = Buffer.concat(head);
    head = [];
    const bom = first.length >= 2 ? first.readUInt16BE(0) : 0;
    let bytes = first;
    let encoding = 'utf8';
    if (bom === 0xfffe) {
      encoding = 'utf16le';
      bytes = first.subarray(2);
    } else if (bom === 0xfeff) {
      encoding = 'utf16be';
      bytes = first.subarray(2);
    } else if (first.subarray(0, BINARY_PROBE).includes(0)) {
      binary = true;
      return;
    }
    if (encoding === 'utf16be') {
      const swapping = new TextDecoder('utf-16be');
      decoder = { write: (chunk) => swapping.decode(chunk, { stream: true }), end: () => swapping.decode() };
    } else {
      decoder = new StringDecoder(encoding);
    }
    splitter.push(decoder.write(bytes));
  };

  return {
    write(chunk) {
      if (binary) return;
      if (decoder !== null) {
        splitter.push(decoder.write(chunk));
        return;
      }
      head.push(Buffer.from(chunk));
      headLength += chunk.length;
      if (headLength >= BINARY_PROBE) start();
    },
    end() {
      if (decoder === null && !binary) start();
      if (binary) return false;
      splitter.push(decoder.end());
      splitter.end();
      return true;
    },
  };
}

/** Reads one file in pieces through `createContentScanner`. Returns false for a binary file. */
export function scanFile(file, onLine) {
  const scanner = createContentScanner(onLine);
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (let read = readSync(fd, buffer); read > 0; read = readSync(fd, buffer)) {
      scanner.write(Buffer.from(buffer.subarray(0, read)));
    }
  } finally {
    closeSync(fd);
  }
  return scanner.end();
}

/** The path as git writes it in a patch header, without its C-style quoting. */
function unquote(text) {
  if (!text.startsWith('"')) return text;
  const bytes = [];
  const escapes = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11 };
  for (const [token, octal, escaped] of text.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/gs)) {
    if (octal !== undefined) bytes.push(Buffer.from([parseInt(octal, 8)]));
    else if (escaped !== undefined) bytes.push(Buffer.from(escapes[escaped] ? [escapes[escaped]] : escaped, 'utf8'));
    else bytes.push(Buffer.from(token, 'utf8'));
  }
  return Buffer.concat(bytes).toString('utf8');
}

/** The new path of a `+++ ` header, or null for a deleted file. */
function headerPath(line) {
  const text = unquote(line.slice(4).replace(/\t$/, ''));
  return text.startsWith('b/') ? text.slice(2) : null;
}

/**
 * Parses the output of the log command below. Handlers: `commit({ sha, authorName, authorEmail, committerName,
 * committerEmail })`, `message(line, number)`, `path(path)` for a path that a commit adds, `renamed(from, to)`,
 * `added(path, line, number)`, `binary(oid, path)` for a change that git shows without content. Lines come without the CR
 * of a CRLF ending, as `createContentScanner` gives them, so an expression anchored at the end matches both.
 */
function createLogParser(marker, handlers) {
  let state = 'none';
  let fields = [];
  let messageLine = 0;
  let paths = new Map(); // blob -> path, for this commit
  let path = null;
  let blob = null;
  let parents = 1;
  let number = 0;
  let lastAdded = false;

  const raw = (line) => {
    const [meta, ...names] = line.split('\t');
    const words = meta.split(' ');
    const status = words.at(-1);
    const target = unquote(names.at(-1) ?? '');
    paths.set(words.at(-2), target);
    if (/[ARC]/.test(status)) handlers.path(target);
    // One status letter and one old name per parent, then the new name; a merge starts with one `:` per parent.
    for (let parent = 0; parent < meta.lastIndexOf(':') + 1; parent += 1) {
      if (status[parent] === 'R') handlers.renamed(unquote(names[parent]), target);
    }
  };

  const withoutCr = (text) => text.replace(/\r$/, '');

  return (line, continued) => {
    if (continued) {
      if (state === 'hunk' && lastAdded) handlers.added(path, withoutCr(line), number - 1);
      else if (state === 'message') handlers.message(withoutCr(line), messageLine);
      return;
    }
    if (line.startsWith(marker)) {
      const rest = line.slice(marker.length);
      if (rest === 'end') {
        state = 'diff';
      } else {
        state = 'fields';
        fields = [rest];
        paths = new Map();
        messageLine = 0;
        lastAdded = false;
      }
      return;
    }
    if (state === 'fields') {
      fields.push(line);
      if (fields.length === 5) {
        const [sha, authorName, authorEmail, committerName, committerEmail] = fields;
        handlers.commit({ sha, authorName, authorEmail, committerName, committerEmail });
        state = 'message';
      }
      return;
    }
    if (state === 'message') {
      messageLine += 1;
      handlers.message(withoutCr(line), messageLine);
      return;
    }
    if (line.startsWith('diff ')) {
      state = 'header';
      path = null;
      blob = null;
      return;
    }
    if (state === 'diff') {
      if (line.startsWith(':')) raw(line);
      return;
    }
    if (line.startsWith('@@')) {
      const at = /^(@{2,}) .*?\+(\d+)(?:,\d+)? @@/.exec(line);
      parents = at ? at[1].length - 1 : 1;
      number = at ? Number(at[2]) : 0;
      state = 'hunk';
      lastAdded = false;
      return;
    }
    if (state === 'header') {
      if (line.startsWith('+++ ')) path = headerPath(line);
      else if (line.startsWith('index ')) blob = /\.\.([0-9a-f]+)/.exec(line)?.[1] ?? null;
      else if (line.startsWith('Binary files ') && paths.has(blob)) handlers.binary(blob, paths.get(blob));
      return;
    }
    if (state === 'hunk') {
      const columns = line.slice(0, parents);
      if (columns.startsWith('\\') || columns.includes('-')) {
        lastAdded = false;
        return;
      }
      // In a merge, a line is new only when no parent had it; a line that came from one side is counted there.
      lastAdded = columns === '+'.repeat(parents);
      if (lastAdded && path !== null) handlers.added(path, withoutCr(line.slice(parents)), number);
      number += 1;
    }
  };
}

/** Streams the history of `revs` (commit ids), or of every ref when `revs` is null, oldest first. */
export async function streamLog(git, revs, handlers) {
  const marker = `caw-scan-${randomBytes(16).toString('hex')} `;
  const format = [`${marker}%H`, '%an', '%ae', '%cn', '%ce', '%B', `${marker}end`].join('%n');
  const splitter = createLineSplitter(createLogParser(marker, handlers));
  const decoder = new StringDecoder('utf8');
  const args = [
    'log',
    '--date-order',
    '--reverse',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-decorate',
    '--no-notes',
    '--encoding=UTF-8',
    '--root',
    '-p',
    '--raw',
    '--full-index',
    '--no-abbrev',
    '-U0',
    '-M',
    '--diff-merges=combined',
    '--combined-all-paths', // the old names of a file renamed while resolving a merge
    '--submodule=short',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    `--format=${format}`,
    ...(revs === null ? ['--all'] : revs),
    '--',
  ];
  await git.stream(args, (chunk) => splitter.push(decoder.write(chunk)));
  splitter.push(decoder.end());
  splitter.end();
}

/** The content of the given blobs, one after the other: `onBlob(oid)` returns `{ write, end }` for its bytes. */
export async function streamBlobs(git, oids, onBlob) {
  if (oids.length === 0) return;
  let pending = Buffer.alloc(0);
  let remaining = -1; // bytes of the current blob still to read; -1: a header line is next
  let sink = null;
  await git.stream(
    ['cat-file', '--batch'],
    (chunk) => {
      let data = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      pending = Buffer.alloc(0);
      while (data.length > 0) {
        if (remaining === -1) {
          const end = data.indexOf(10);
          if (end === -1) break;
          const [oid, type, size] = data.subarray(0, end).toString('utf8').split(' ');
          data = data.subarray(end + 1);
          if (size === undefined) continue; // "<oid> missing"
          remaining = Number(size) + 1; // the content and one line feed
          sink = type === 'blob' ? onBlob(oid) : null;
        } else {
          const take = Math.min(remaining, data.length);
          const content = Math.min(take, remaining - 1);
          if (content > 0) sink?.write(data.subarray(0, content));
          remaining -= take;
          data = data.subarray(take);
          if (remaining === 0) {
            sink?.end();
            remaining = -1;
          }
        }
      }
      pending = Buffer.from(data);
    },
    `${oids.join('\n')}\n`,
  );
}

/** Every ref: `{ name, type, oid, target, targetType, tagger, taggerEmail, message }` (the last three of annotated tags). */
export function listRefs(git, patterns = []) {
  const marker = `caw-ref-${randomBytes(16).toString('hex')}`;
  const format = [
    '%(refname)',
    '%(objecttype)',
    '%(objectname)',
    '%(*objecttype)',
    '%(*objectname)',
    '%(taggername)',
    '%(taggeremail)',
    '%(contents)',
  ].join('%00');
  const text = git.output(['for-each-ref', `--format=${format}%00${marker}`, ...patterns]);
  const refs = [];
  for (const record of text.split(marker)) {
    const [name, type, oid, peeledType, peeled, tagger, taggerEmail, message] = record.replace(/^\n/, '').split('\0');
    if (message === undefined) continue;
    const tag = type === 'tag';
    refs.push({
      name,
      type,
      oid,
      targetType: tag ? peeledType : type,
      target: tag ? peeled : oid,
      tagger: tag ? tagger : '',
      taggerEmail: tag ? taggerEmail.replace(/^<|>$/g, '') : '',
      message: tag ? message : '',
    });
  }
  return refs;
}
