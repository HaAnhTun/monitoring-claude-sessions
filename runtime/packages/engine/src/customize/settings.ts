// `settings.json` (ADR 0121): the one switch, read while the app runs, so that turning customization on or off never needs
// a restart, which would end every terminal. A person may edit it by hand; it is read like any other change.
import { CustomizeSettingsSchema, type CustomizeSettings } from '@mcs/shared/layout';

import { CustomizeError, type FilesIo, type Stored } from './files-io.ts';
import type { CustomizeFs } from './fs.ts';

const SETTINGS_MAX_BYTES = 4_096;

export const DEFAULT_SETTINGS: CustomizeSettings = Object.freeze({ schema: 'caw.customize/1', enabled: false });

export interface ReadSettings {
  /** What holds now; `null` for a file the store cannot use, so that what it had stays. */
  readonly settings: CustomizeSettings | null;
  readonly file: Stored<CustomizeSettings>;
}

export async function readSettings(io: FilesIo): Promise<ReadSettings> {
  const file = await io.readRecord(io.paths.settings, SETTINGS_MAX_BYTES, 'caw\\.customize', CustomizeSettingsSchema);
  if (file.state === 'ok') return { settings: file.value, file };
  return { settings: file.state === 'absent' ? DEFAULT_SETTINGS : null, file };
}

/** Under the instance mutex. A file of a newer version or behind a link is never written over. */
export async function writeSettings(
  io: FilesIo,
  fs: CustomizeFs,
  patch: { readonly enabled?: boolean | undefined },
): Promise<CustomizeSettings> {
  await io.assertFolders();
  const { settings, file } = await readSettings(io);
  if (file.state === 'newer') throw new CustomizeError('schema_newer', file.findings);
  if (file.state === 'link' || file.state === 'unreadable') throw new CustomizeError('state_unwritable');
  const enabled = patch.enabled ?? (settings ?? DEFAULT_SETTINGS).enabled;
  const next: CustomizeSettings = { schema: 'caw.customize/1', enabled };
  await fs.writeAtomic(io.paths.settings, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
