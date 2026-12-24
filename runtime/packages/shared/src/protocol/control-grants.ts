// The closed lists and shapes of agent control (ADR 0116): what a grant may do, the modes of the switch, the shapes of the ids
// and of the bearer. Zod-free: the control channel imports them through the protocol entry, and `../api/control.ts` builds its
// schemas from them and re-exports them.

/** What a grant may allow. There is no verb that answers a dialog, sends keys or runs a command. */
export const CONTROL_VERBS = ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'] as const;
export type ControlVerb = (typeof CONTROL_VERBS)[number];

/** `off` at every start; only a person in the app window turns control `on`. */
export const CONTROL_MODES = ['off', 'on', 'paused'] as const;
export type ControlMode = (typeof CONTROL_MODES)[number];

export const CONTROL_PAUSED_REASONS = ['human', 'audit_failed'] as const;
export type ControlPausedReason = (typeof CONTROL_PAUSED_REASONS)[number];

/** A grant that a person creates in the app window. A list of one, so that the wire shape stays when another kind comes. */
export const GRANT_KINDS = ['script'] as const;
export type GrantKind = (typeof GRANT_KINDS)[number];

export const GRANT_ID_RE = /^g_[0-9a-f]{12}$/;

/** The secret of a grant: 48 characters. Shown once to the person who created the grant, stored as a hash only. */
export const CONTROL_BEARER_RE = /^cawg_[A-Za-z0-9_-]{43}$/;

/** Names one typed prompt: a sequence number and a keyed fingerprint. It carries no text. */
export const PROMPT_TOKEN_RE = /^pt_[0-9]{1,6}_[0-9a-f]{12}$/;

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const GRANT_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

/** The routes below this prefix take the bearer of a grant and nothing else; no other route does. */
export const CONTROL_ROUTE_PREFIX = '/api/v3/control/';
