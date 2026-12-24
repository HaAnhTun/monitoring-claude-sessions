// The folder of the customization store and the names in it (ADR 0121): `<instanceDir>/customize/`. The engine owns every
// part of it except `layouts/`, whose files a person or an agent writes. No name from a client is joined into a path before
// it matches its pattern.
import path from 'node:path';

import { LayoutIdSchema } from '@mcs/shared/layout';

import type { WorkspaceRef } from '../workspace/paths.ts';

export const CUSTOMIZE_DIRNAME = 'customize';

export interface CustomizePaths {
  readonly dir: string;
  readonly layouts: string;
  readonly history: string;
  readonly proposals: string;
  readonly trash: string;
  /** `active.json`: the commit point. */
  readonly active: string;
  readonly settings: string;
}

export function customizePaths(ws: Pick<WorkspaceRef, 'dir'>): CustomizePaths {
  const dir = path.join(ws.dir, CUSTOMIZE_DIRNAME);
  return {
    dir,
    layouts: path.join(dir, 'layouts'),
    history: path.join(dir, 'history'),
    proposals: path.join(dir, 'proposals'),
    trash: path.join(dir, 'trash'),
    active: path.join(dir, 'active.json'),
    settings: path.join(dir, 'settings.json'),
  };
}

export function isLayoutId(id: string): boolean {
  return LayoutIdSchema.safeParse(id).success;
}

export function layoutFileName(id: string): string {
  if (!isLayoutId(id)) throw new RangeError('not a layout id');
  return `${id}.json`;
}

/** The layout id of a file name in `layouts/`; `null` for every other file. */
export function layoutIdOfFile(name: string): string | null {
  const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
  return isLayoutId(id) ? id : null;
}

const SEQ_DIGITS = 6;
const HISTORY_FILE_RE = /^(\d{6,15})-([0-9a-f]{8})\.json$/;

/** `<seq, zero-padded>-<first 8 digits of the hash>.json`. */
export function historyFileName(seq: number, hash: string): string {
  return `${String(seq).padStart(SEQ_DIGITS, '0')}-${hash.slice('sha256:'.length, 'sha256:'.length + 8)}.json`;
}

export interface HistoryName {
  readonly name: string;
  readonly seq: number;
}

export function parseHistoryFileName(name: string): HistoryName | null {
  const seq = HISTORY_FILE_RE.exec(name)?.[1];
  return seq === undefined ? null : { name, seq: Number(seq) };
}

const TRASH_FILE_RE = /^[a-z][a-z0-9-]{0,39}-([0-9a-f]{20})\.json$/;

/** `<id>-<12 hex digits of the time><8 random digits>.json`: the part after the id sorts by age. */
export function trashFileName(id: string, nowMs: number, random: string): string {
  return `${id}-${nowMs.toString(16).padStart(12, '0')}${random}.json`;
}

/** The sort key of a file in `trash/`; `null` for a file the store did not put there. */
export function trashAgeKey(name: string): string | null {
  return TRASH_FILE_RE.exec(name)?.[1] ?? null;
}

/** The temporary file that an atomic write of the store leaves when the process dies before the rename. */
export const TEMP_FILE_RE = /\.json\.\d+\.[0-9a-f]{8}\.tmp$/;
