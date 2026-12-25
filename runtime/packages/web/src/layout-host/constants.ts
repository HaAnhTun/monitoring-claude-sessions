// Every number and name of the layout host, each written once (design of the workspace host, section 7.8).
import { MAX_VISIBLE_TERMINALS } from '@mcs/shared/layout';

import { MQ_NARROW_TABLE, MQ_SHEET } from '../state/use-media-query.ts';

export { MAX_VISIBLE_TERMINALS };

export const LAYOUT_POLL_MS = 2000;
/** How often a page asks whether customization was turned on again. */
export const LAYOUT_OFF_RECHECK_MS = 60_000;
/** Crashes of one panel within the window after which it stays off until the page is loaded again. */
export const CRASH_LIMIT = 3;
export const CRASH_WINDOW_MS = 60_000;
/** Problems of an invalid config that the card shows before the rest is folded away. */
export const CONFIG_FINDINGS_SHOWN = 5;
export const PREVIEW_HOLD_MAX_MS = 300_000;
export const UNDO_NOTICE_MS = 30_000;
export const RESIZE_DEBOUNCE_MS = 600;
export const REPORT_DEBOUNCE_MS = 500;
export const REPORT_MIN_INTERVAL_MS = 1000;
/** The body of a render report stays within the limit of every write of this client (the route takes more). */
export const REPORT_MAX_BYTES = 4096;
/** A terminal is mounted only in a content box of at least this size, so a sliver never resizes its process. */
export const TERMINAL_FLOOR_PX = { width: 160, height: 64 } as const;
/** Below this the whole layout is one tab group. */
export const NARROW_QUERY = MQ_SHEET;
/** Below this the column of the project list is at most `LIST_COLUMN_COMPACT_PX`, as before the layout host. */
export const LIST_COMPACT_QUERY = MQ_NARROW_TABLE;
export const LIST_COLUMN_COMPACT_PX = 280;
export const PREVIEW_PARAM = 'preview';
export const SAFE_PARAM = 'safe';
export const HOST_ATTR = 'data-instance';
/** Starts every id the splitter library puts into the page; a dot is in no panel id and in no other id of the app. */
export const LIBRARY_ID_PREFIX = 'lhost.';
