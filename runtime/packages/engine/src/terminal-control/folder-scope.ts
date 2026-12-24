// The folders of a grant (design 5.12, ADR 0116): where a script may start a session. Containment is decided on the real
// path, at a separator boundary and with the case rule of the platform, so a link that leads out of a granted folder is
// outside it. The roots of a grant are stored in their real spelling when a person creates it.
import { realpath } from 'node:fs/promises';

import type { FolderService } from '../folders/service.ts';
import type { HostPlatform } from '../platform/host.ts';
import { TerminalError } from '../terminal/errors.ts';
import { folderKey, normalizeFolder } from '../terminal/folder.ts';
import { ControlError } from './errors.ts';

/** The longest folder name that a view shows, in code points. */
const LABEL_MAX = 64;

/** The real path of a folder, or null when it cannot be resolved. */
export type FolderRealpath = (folder: string) => Promise<string | null>;

/** The folders a grant can name: the rows of the folder list, by project key. */
export interface FolderPort {
  find(key: string): Promise<string | null>;
}

const nodeRealpath: FolderRealpath = async (folder) => {
  try {
    return await realpath(folder);
  } catch {
    return null;
  }
};

/** Whether `folder` is `root` or lies below it. Both are compared as the terminal service spells a folder. */
export function isInsideFolder(folder: string, root: string, platform: HostPlatform): boolean {
  const inner = folderKey(folder, platform);
  const outer = folderKey(root, platform);
  const separator = platform === 'win32' ? '\\' : '/';
  const below = outer.endsWith(separator) ? outer : `${outer}${separator}`;
  return inner === outer || inner.startsWith(below);
}

/** The spelling and the real path of a working folder; null when the text or what it resolves to is no such folder. */
export async function realFolder(
  folder: string,
  o: { readonly platform: HostPlatform; readonly realpath?: FolderRealpath | undefined },
): Promise<string | null> {
  const spelled = normalizeFolder(folder, o.platform);
  if (spelled === null) return null;
  const real = await (o.realpath ?? nodeRealpath)(spelled);
  return real === null ? null : normalizeFolder(real, o.platform);
}

/**
 * The folder a new session starts in: the one asked for, or the only granted one. Throws `grant_scope` for a folder outside
 * the grant and the terminal's `FOLDER_INVALID` for a text that is no folder, or when two roots leave the choice open.
 */
export async function resolveSpawnFolder(o: {
  readonly requested: string | undefined;
  readonly roots: readonly string[];
  readonly platform: HostPlatform;
  readonly realpath?: FolderRealpath | undefined;
}): Promise<string> {
  const [first] = o.roots;
  if (first === undefined) throw new ControlError('grant_scope');
  const wanted = o.requested ?? (o.roots.length === 1 ? first : undefined);
  const folder = wanted === undefined ? null : await realFolder(wanted, o);
  if (folder === null) throw new TerminalError('FOLDER_INVALID');
  if (!o.roots.some((root) => isInsideFolder(folder, root, o.platform))) throw new ControlError('grant_scope');
  return folder;
}

/** The last segment of a folder, never a path: the drive letter for the root of a drive, `root` for `/`. */
export function folderLabel(folder: string): string {
  const last =
    folder
      .split(/[\\/]/)
      .filter((segment) => segment !== '')
      .at(-1) ?? 'root';
  return Array.from(last.replace(/\p{Cc}|:$/gu, '') || 'root')
    .slice(0, LABEL_MAX)
    .join('');
}

export function createFolderPort(folders: Pick<FolderService, 'list'>): FolderPort {
  return {
    async find(key) {
      return (await folders.list()).folders.find((folder) => folder.key === key)?.path ?? null;
    },
  };
}
