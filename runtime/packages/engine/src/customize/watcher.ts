// The poll of the running store (ADR 0121): a timer is the truth and `fs.watch` only asks for an earlier look (ADR 0052).
// It knows nothing of layouts: it runs one step at a time, and tells the store from the names, sizes and times of its
// files whether there is something to read again.
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

import { createWatchHint, type WatchHint } from '../platform/watch-hint.ts';
import { layoutFileName, type CustomizePaths } from './paths.ts';

/** Runs on every tick, after the store looked at its files. It must not call `tickNow`: that call would wait for it. */
export type TickJob = () => void | Promise<void>;

/** A folder that someone filled with files is not read further than this. */
const SCAN_MAX_ENTRIES = 200;

async function stamp(file: string): Promise<string> {
  try {
    const stats = await lstat(file, { bigint: true });
    return `${String(stats.size)}:${String(stats.mtimeNs)}:${String(stats.ino)}:${String(stats.nlink)}`;
  } catch {
    return '-';
  }
}

/**
 * One string that changes when `settings.json`, `active.json`, a working copy or a proposal does. The working copy of the
 * `served` layout is always looked at: files that sort before it never push it past the bound.
 */
export async function scanSignature(paths: CustomizePaths, served?: string): Promise<string> {
  const files = [paths.settings, paths.active];
  if (served !== undefined) files.push(path.join(paths.layouts, layoutFileName(served)));
  for (const folder of [paths.layouts, paths.proposals]) {
    const names = await readdir(folder).catch(() => []);
    files.push(
      ...names
        .sort()
        .slice(0, SCAN_MAX_ENTRIES)
        .map((name) => path.join(folder, name)),
    );
  }
  const stamps = await Promise.all(files.map(async (file) => `${file}=${await stamp(file)}`));
  return stamps.join('\n');
}

export interface PollerOptions {
  /** The folder the hint watches. */
  readonly dir: string;
  readonly intervalMs: number;
  /** One step; it reports its own failures and never rejects. */
  readonly run: () => Promise<void>;
}

export interface Poller {
  /** Arms the timer, and with `hint` the watch. A second call changes nothing. */
  start(hint: boolean): void;
  /** Drops the timer and the watch, and waits for a step that runs. */
  stop(): Promise<void>;
  /** A step that starts after this call; calls made while one waits share it. */
  tickNow(): Promise<void>;
}

export function createPoller({ dir, intervalMs, run }: PollerOptions): Poller {
  let armed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let watch: WatchHint | null = null;
  let waiting: Promise<void> | null = null;
  let last: Promise<void> = Promise.resolve();

  function tickNow(): Promise<void> {
    if (waiting !== null) return waiting;
    const next = last.then(() => {
      waiting = null;
      return run();
    });
    waiting = next;
    last = next.catch(() => undefined);
    return next;
  }

  function arm(): void {
    timer = setTimeout(() => {
      timer = null;
      void tickNow().finally(() => {
        if (armed && timer === null) arm();
      });
    }, intervalMs);
    timer.unref();
  }

  return {
    tickNow,
    start(hint) {
      if (armed) return;
      armed = true;
      if (hint) watch = createWatchHint(dir, () => void tickNow());
      arm();
    },
    async stop() {
      armed = false;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      watch?.close();
      watch = null;
      await last;
    },
  };
}
