// The files the repository guards read (rename-guard, cli-name-guard, docs-consistency): what git tracks, or a walk of the
// tree when the folder is no git work tree (the Docker harness unpacks a tar without `.git`).
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export const REPO = resolve(import.meta.dirname, '..', '..', '..');

/** Folder names skipped by the fallback walk: dependencies, build output, run results and local working folders. */
const SKIP_NAMES = new Set([
  'node_modules',
  'dist',
  '.git',
  '.dev',
  '.claude',
  'coverage',
  'test-results',
  'playwright-report',
]);

function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (SKIP_NAMES.has(name)) continue;
      const full = join(dir, name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) visit(full);
      else out.push(relative(root, full).split(sep).join('/'));
    }
  };
  visit(root);
  return out;
}

function listed(root: string): string[] {
  if (!existsSync(join(root, '.git'))) return walk(root);
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  return out
    .toString('utf8')
    .split('\0')
    .filter((path) => path !== '');
}

/** Repository-relative paths with forward slashes; a tracked file that was deleted is left out. */
export function trackedFiles(root: string = REPO): string[] {
  return listed(root).filter((path) => existsSync(join(root, path)));
}

/** The text of a file, or `null` for a binary file (one that holds a NUL byte). */
export function readText(path: string, root: string = REPO): string | null {
  const bytes = readFileSync(join(root, path));
  return bytes.includes(0) ? null : bytes.toString('utf8');
}

/** The committed bundle: built from the guarded sources (`bundle:check`), with hashed file names. */
export const isBundle = (path: string): boolean => /^skills\/[^/]+\/bundle\//.test(path);
