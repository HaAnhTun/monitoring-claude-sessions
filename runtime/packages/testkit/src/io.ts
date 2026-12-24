// File operations of the scenarios that a plain write cannot express (06 6.2): the age of a file as the clock of the
// fixture states it, and the writer that keeps one file handle open, the way a live client writes its transcript (the
// Windows sharing case of survey E7).
import { closeSync, openSync, writeSync } from 'node:fs';
import { utimes } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

/** Sets the access and modification time of `path` to `ageS` seconds before `nowMs`. */
export async function setAge(path: string, nowMs: number, ageS: number): Promise<void> {
  const at = new Date(nowMs - ageS * 1000);
  await utimes(path, at, at);
}

export interface OpenHandleOptions {
  /** How long the file stays open after the last line. */
  readonly holdMs: number;
  /** The pause between two lines. */
  readonly gapMs: number;
}

/**
 * Appends `lines` to `path` through one file descriptor, one write per line (a line without its line feed gets one), and
 * closes it `holdMs` after the last one. Answers the descriptor and the number of write calls.
 */
export async function appendWithOpenHandle(
  path: string,
  lines: readonly string[],
  o: OpenHandleOptions,
): Promise<{ fd: number; writes: number }> {
  const fd = openSync(path, 'a');
  let writes = 0;
  try {
    for (const [i, line] of lines.entries()) {
      if (i > 0) await delay(o.gapMs);
      const bytes = Buffer.from(line.endsWith('\n') ? line : `${line}\n`, 'utf8');
      for (let at = 0; at < bytes.length; writes += 1) at += writeSync(fd, bytes, at);
    }
    await delay(o.holdMs);
  } finally {
    closeSync(fd);
  }
  return { fd, writes };
}
