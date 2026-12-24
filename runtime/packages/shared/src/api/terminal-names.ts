// The name of a terminal session and the folder path as a route takes them. A leaf of its own because both `terminal.ts`,
// which re-exports them, and `control.ts`, whose view the terminal event feed carries, build schemas from them.
import { z } from 'zod';

import { folderPathIssue } from '../folders/index.ts';

/** The session name of MTOP: it appears in URLs and in the socket path, so no dot, slash, backslash, NUL or space. */
export const TERMINAL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const TerminalNameSchema = z.string().regex(TERMINAL_NAME_RE);

/** Path parameters of the routes that name one terminal session. */
export const TerminalNameParamsSchema = z.strictObject({ name: TerminalNameSchema });

const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * A folder path as a route takes or sends it: 1 to 1024 characters, no control character (NUL, a line break, DEL, C1) and
 * no UNC or device path (`\\host\share`, `//host`, `\\?\`, `\\.\`, `\??\`): Windows would try to reach another machine and
 * could leak credentials over SMB. The relative, drive and name rules are the engine's (`windowsFolderPath`), which answers
 * `folder_invalid` with a reason; the first two checks here keep the worst inputs out of every layer.
 */
export const FolderPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((path) => !CONTROL_CHARACTER.test(path), { error: 'A folder path has no control characters' })
  .refine(
    (path) => {
      const issue = folderPathIssue(path);
      return issue !== 'unc' && issue !== 'device';
    },
    { error: 'A folder on a network share or a device is not allowed' },
  );
