// The file access of the customization store (ADR 0121), and the seam a test replaces. A read looks (`lstat`), opens, and
// checks what it opened (`fstat`): a regular file with one name and the same device and inode as the one looked at. The
// `lstat`-only check of `workspace/fsio.ts` would let a hard link to another file of the user, or a swap between the check
// and the read, be read and parsed. Writes are atomic replaces (`platform/fsx.ts`, ADR 0058), so they never write through a
// link either; the caller checks the folders.
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleepMs } from 'node:timers/promises';

import { atomicWriteFile, retryBusy, unlinkWithRetry } from '../platform/fsx.ts';

/**
 * `link`: a symbolic link, a junction or a file with more than one name. `changed`: the path held another file at the open
 * than at the look; a new read may succeed. `unreadable`: not a regular file, or the system refuses it.
 */
export type FsRead =
  | { readonly kind: 'ok'; readonly bytes: Buffer }
  | { readonly kind: 'absent' | 'link' | 'changed' | 'too_large' | 'unreadable' };

/** `link`: a link, a junction or not a folder at all: nothing is read from or written into it. */
export type DirState = 'ok' | 'absent' | 'link';

export interface CustomizeFs {
  read(file: string, maxBytes: number): Promise<FsRead>;
  /** The names in a folder; an absent folder is empty. */
  list(dir: string): Promise<string[]>;
  dirState(dir: string): Promise<DirState>;
  /** Creates the folder of `file` when needed and replaces `file` atomically. */
  writeAtomic(file: string, data: string | Uint8Array): Promise<void>;
  /** Writes `data` to `copy` unless something is there already. */
  keepCopy(copy: string, data: Uint8Array): Promise<void>;
  /** Renames, creating the target folder; a link is moved as a link. */
  move(from: string, to: string): Promise<void>;
  /** An absent file is fine. */
  remove(file: string): Promise<void>;
}

export interface NodeCustomizeFsHooks {
  /** Tests only: runs between the look and the open of a read. */
  readonly beforeOpen?: (file: string) => void | Promise<void>;
}

const BUSY_BUDGET_MS = 3000;
const FILE_MODE = 0o600;
/** Windows has neither flag, although the types of Node say every platform does. */
const posixOnly: Partial<Pick<typeof constants, 'O_NOFOLLOW' | 'O_NONBLOCK'>> = constants;
/** A link is refused at the open where the platform can; a pipe that was swapped in never blocks the open. */
const READ_FLAGS = constants.O_RDONLY | (posixOnly.O_NOFOLLOW ?? 0) | (posixOnly.O_NONBLOCK ?? 0);

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

const isMissing = (error: unknown): boolean => codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR';

function retried<T>(op: () => Promise<T>): Promise<T> {
  return retryBusy(op, {
    startedAt: performance.now(),
    budgetMs: BUSY_BUDGET_MS,
    now: () => performance.now(),
    sleep: (ms) => sleepMs(ms),
  });
}

/** At most `limit` bytes from the start of the open file, however large `stat` said it is. */
async function readUpTo(handle: FileHandle, limit: number): Promise<Buffer> {
  const buffer = Buffer.alloc(limit);
  let total = 0;
  while (total < limit) {
    const { bytesRead } = await handle.read(buffer, total, limit - total, total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

async function readChecked(handle: FileHandle, before: BigIntStats, maxBytes: number): Promise<FsRead> {
  const after = await handle.stat({ bigint: true });
  if (after.nlink > 1n) return { kind: 'link' };
  if (!after.isFile() || after.nlink !== 1n || after.dev !== before.dev || after.ino !== before.ino) {
    return { kind: 'changed' };
  }
  if (after.size > BigInt(maxBytes)) return { kind: 'too_large' };
  // one byte more than the limit, so a file that grows after the stat is still refused
  const bytes = await readUpTo(handle, maxBytes + 1);
  return bytes.length > maxBytes ? { kind: 'too_large' } : { kind: 'ok', bytes };
}

async function readHardened(file: string, maxBytes: number, hooks: NodeCustomizeFsHooks): Promise<FsRead> {
  try {
    const before = await lstat(file, { bigint: true });
    if (before.isSymbolicLink() || (before.isFile() && before.nlink > 1n)) return { kind: 'link' };
    if (!before.isFile()) return { kind: 'unreadable' };
    await hooks.beforeOpen?.(file);
    const handle = await retried(() => open(file, READ_FLAGS));
    try {
      return await readChecked(handle, before, maxBytes);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isMissing(error)) return { kind: 'absent' };
    return { kind: codeOf(error) === 'ELOOP' ? 'link' : 'unreadable' };
  }
}

export function createNodeCustomizeFs(hooks: NodeCustomizeFsHooks = {}): CustomizeFs {
  return {
    read: (file, maxBytes) => readHardened(file, maxBytes, hooks),
    async list(dir) {
      try {
        return await readdir(dir);
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    },
    async dirState(dir) {
      try {
        const stats = await lstat(dir);
        return !stats.isSymbolicLink() && stats.isDirectory() ? 'ok' : 'link';
      } catch (error) {
        if (isMissing(error)) return 'absent';
        throw error;
      }
    },
    async writeAtomic(file, data) {
      await mkdir(path.dirname(file), { recursive: true });
      await atomicWriteFile(file, data, { mode: FILE_MODE });
    },
    async keepCopy(copy, data) {
      await mkdir(path.dirname(copy), { recursive: true });
      try {
        // exclusive: the first copy is the one worth keeping, and an existing link is not followed
        await writeFile(copy, data, { flag: 'wx', mode: FILE_MODE });
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') throw error;
      }
    },
    async move(from, to) {
      await mkdir(path.dirname(to), { recursive: true });
      await retried(() => rename(from, to));
    },
    async remove(file) {
      await unlinkWithRetry(file, BUSY_BUDGET_MS);
    },
  };
}
