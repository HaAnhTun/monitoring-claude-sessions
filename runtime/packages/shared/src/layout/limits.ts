// Limits of the layout system (ADR 0120). Constants, never config keys.

/** Largest layout document, in UTF-8 bytes. */
export const LAYOUT_MAX_BYTES = 262_144;

export const MAX_PANELS = 24;
/** Tree depth in nodes: the root is 1, so 6 allows five nested splits above a panel or a tab group. */
export const MAX_DEPTH = 6;
export const MAX_SPLIT_CHILDREN = 12;
export const MAX_TAB_ITEMS = 12;

/** Smallest fixed size of a child, in CSS pixels. */
export const MIN_PX = 40;
export const MAX_PX = 4_000;
export const MAX_WEIGHT = 1_000;

/** Terminals visible at the same time (a tab group counts its active item only). */
export const MAX_VISIBLE_TERMINALS = 2;
/** About 80 columns. */
export const TERMINAL_MIN_WIDTH_PX = 600;

/** A window at most this wide shows the whole layout as one tab group (ADR 0125): the narrow query of the app. */
export const NARROW_MAX_WIDTH_PX = 899;

/** Largest `config` of one panel instance, as compact JSON in UTF-8 bytes. */
export const CONFIG_MAX_BYTES = 4_096;
/** All `x-` notes of one document together, as compact JSON in UTF-8 bytes. */
export const NOTES_MAX_BYTES = 4_096;

/**
 * Container depth the pre-scan accepts. One level for the document, three per tree level (node, `children`, child), the tab
 * `items`, and room for the documents that wrap a layout one level down (a revision, a proposal): a tree of `MAX_DEPTH`
 * needs 18. zod overflows the stack near 2,000 levels, far above this.
 */
export const JSON_MAX_DEPTH = 24;
/** JSON values (containers and primitives) the pre-scan accepts. */
export const JSON_MAX_NODES = 4_000;

/** Findings one parse returns at most. */
export const FINDINGS_MAX = 64;
export const FINDING_MESSAGE_MAX = 400;
/** Longest key of a document that a finding repeats in its path. */
export const PATH_SEGMENT_MAX = 64;
export const FIX_MAX_OPS = 8;

export const MAX_OPS_PER_BATCH = 64;
export const OPS_BODY_MAX_BYTES = 16_384;
export const REPORT_BODY_MAX_BYTES = 8_192;

export const MAX_LAYOUT_FILES = 24;
export const HISTORY_KEEP = 50;
export const TRASH_KEEP = 20;

export const PROPOSAL_TTL_MS = 86_400_000;
export const PROPOSALS_PENDING_MAX = 20;
export const PROPOSALS_KEEP = 50;
export const REQUEST_MAX_CHARS = 500;
export const ASSUMPTIONS_MAX = 8;
export const ASSUMPTION_MAX_CHARS = 200;

export const RESIZE_COALESCE_MS = 60_000;
export const MAX_SLOTS = 32;
export const REPORT_MAX_CLIENTS = 8;
export const REPORT_TTL_MS = 120_000;
export const DRIFT_POLL_MS = 1_000;
