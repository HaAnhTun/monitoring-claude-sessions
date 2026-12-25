// The wire contract of agent control (ADR 0116): what a grant is, what a person sees of it, the bodies, queries and answers of
// the 17 control routes, the audit line and the hard limits. Agents reach terminals only through these typed operations: there
// is no field for keys, bytes, a command, arguments, an environment or an answer to a dialog. Every object is strict. No view,
// event or audit line holds a bearer, a prompt or a path of the caller; the bearer appears once, in the answer to the person who
// created the grant. The content rules of a prompt (which first characters and which control characters are refused) are the
// engine's, so that they answer `prompt_invalid` with an issue and not `validation_failed`.
import { z } from 'zod';

import { utf8Length } from '../protocol/control.ts';
import {
  CONTROL_BEARER_RE,
  CONTROL_MODES,
  CONTROL_PAUSED_REASONS,
  CONTROL_VERBS,
  GRANT_ID_RE,
  GRANT_KINDS,
  GRANT_LABEL_RE,
  IDEMPOTENCY_KEY_RE,
  PROMPT_TOKEN_RE,
} from '../protocol/control-grants.ts';
import { LifecycleStateSchema, StateAssessmentSchema } from './entities.ts';
import { csvOf } from './filters.ts';
import { CountSchema, ProjectIdSchema, intString } from './ids.ts';
import { FolderPathSchema, TerminalNameSchema } from './terminal-names.ts';
import { IsoTimeSchema, NullableIsoTimeSchema } from './time.ts';

export * from '../protocol/control-grants.ts';

// ---- limits ------------------------------------------------------------------------------------------------------------

/**
 * Reviewed constants, not configuration: a config key would be a way to widen grants without a person in the browser. A
 * person picks the values of one grant inside these caps.
 */
export const CONTROL_LIMITS = {
  /** The absolute life of a grant. */
  scriptTtlSeconds: { min: 900, default: 14_400, max: 86_400 },
  /** Live grants of an instance. */
  maxGrants: 8,
  grantFoldersMax: 16,
  grantNamedMax: 16,
  /** Sessions a grant may start in its life. */
  maxChildren: { default: 3, cap: 6 },
  /** Of those, alive at once. */
  maxLive: { default: 3, cap: 6 },
  maxPrompts: { default: 50, cap: 200 },
  promptsPerMinute: { default: 6, cap: 12 },
  /** UTF-8 bytes of one prompt. */
  promptMaxBytes: 16_384,
  /** The body of a route that carries a prompt: JSON escapes can double the text. */
  promptBodyMaxBytes: 65_536,
  requestsPerSecond: 20,
  requestsBurst: 40,
  /** Code points of a note on a session row. */
  noteMaxChars: 80,
  noteTtlSeconds: { default: 1800, max: 14_400 },
  /** One `wait` call; a longer wait is a loop of the client. */
  waitMinMs: 1000,
  waitDefaultMs: 120_000,
  waitMaxMs: 240_000,
  waitsPerGrant: 4,
  waitsPerInstance: 16,
  /** UTF-8 bytes of the assistant text of `result`. */
  resultMaxBytes: 65_536,
  /** Lines of one read of the audit. */
  auditTailMax: 200,
} as const;

/** The most sessions, controlled rows or notes a list carries (the largest value of `terminal.maxSessions`). */
const MAX_LISTED = 64;

// ---- building blocks ----------------------------------------------------------------------------------------------------

export const ControlVerbSchema = z.enum(CONTROL_VERBS);
export const ControlModeSchema = z.enum(CONTROL_MODES);
export const GrantKindSchema = z.enum(GRANT_KINDS);

const GrantIdSchema = z.string().regex(GRANT_ID_RE);
const GrantLabelSchema = z.string().regex(GRANT_LABEL_RE);
const PromptTokenSchema = z.string().regex(PROMPT_TOKEN_RE);
const HexSchema = z.string().regex(/^[0-9a-f]{12}$/);
const VerbsSchema = z.array(ControlVerbSchema).min(1).max(CONTROL_VERBS.length);

/** The last segment of a session's folder: never a path. */
const FolderNameSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((name) => !/[\\/\p{Cc}]/u.test(name), { error: 'A folder name is one segment' });

/** A note: 1 to 80 code points (a code point is at most two UTF-16 units). */
const NoteTextSchema = z
  .string()
  .min(1)
  .max(CONTROL_LIMITS.noteMaxChars * 2)
  .refine((text) => Array.from(text).length <= CONTROL_LIMITS.noteMaxChars, { error: 'A note is too long' });

export const PromptTextSchema = z
  .string()
  .min(1)
  .max(CONTROL_LIMITS.promptMaxBytes)
  .refine((text) => utf8Length(text) <= CONTROL_LIMITS.promptMaxBytes, { error: 'A prompt is too large' });

// ---- views -----------------------------------------------------------------------------------------------------------------

export const GrantBudgetsSchema = z.strictObject({
  maxChildren: z.number().int().min(0).max(CONTROL_LIMITS.maxChildren.cap),
  maxLive: z.number().int().min(0).max(CONTROL_LIMITS.maxLive.cap),
  maxPrompts: z.number().int().min(0).max(CONTROL_LIMITS.maxPrompts.cap),
  promptsPerMinute: z.number().int().min(1).max(CONTROL_LIMITS.promptsPerMinute.cap),
});
export type GrantBudgets = z.infer<typeof GrantBudgetsSchema>;

export const GrantUsageSchema = z.strictObject({
  children: CountSchema,
  live: CountSchema,
  prompts: CountSchema,
  uses: CountSchema,
});
export type GrantUsage = z.infer<typeof GrantUsageSchema>;

/** A grant as a person and its holder see it: no secret and no hash of one. */
export const GrantViewSchema = z.strictObject({
  id: GrantIdSchema,
  label: GrantLabelSchema,
  kind: GrantKindSchema,
  /** The terminal a session grant belongs to; `null` for a script grant. */
  subject: TerminalNameSchema.nullable(),
  verbs: VerbsSchema,
  folders: z
    .array(z.strictObject({ key: ProjectIdSchema, path: FolderPathSchema }))
    .max(CONTROL_LIMITS.grantFoldersMax),
  named: z.array(TerminalNameSchema).max(CONTROL_LIMITS.grantNamedMax),
  allowUnpromptedChildren: z.boolean(),
  budgets: GrantBudgetsSchema,
  used: GrantUsageSchema,
  createdAt: IsoTimeSchema,
  expiresAt: IsoTimeSchema,
  idleExpiresAt: NullableIsoTimeSchema,
  lastUsedAt: NullableIsoTimeSchema,
});
export type GrantView = z.infer<typeof GrantViewSchema>;

export const ControlledSessionSchema = z.strictObject({
  name: TerminalNameSchema,
  grantId: GrantIdSchema,
  role: z.enum(['child', 'named']),
  lastPromptAt: NullableIsoTimeSchema,
});
export type ControlledSession = z.infer<typeof ControlledSessionSchema>;

/** Text of an agent: untrusted wherever it is shown. */
export const ControlNoteSchema = z.strictObject({
  name: TerminalNameSchema,
  text: NoteTextSchema,
  expiresAt: IsoTimeSchema,
});
export type ControlNote = z.infer<typeof ControlNoteSchema>;

const viewShape = {
  mode: ControlModeSchema,
  pausedReason: z.enum(CONTROL_PAUSED_REASONS).nullable(),
  grants: z.array(GrantViewSchema).max(CONTROL_LIMITS.maxGrants),
  controlled: z.array(ControlledSessionSchema).max(MAX_LISTED),
  /** Sessions a person took back: no grant can use them. */
  takenOver: z.array(TerminalNameSchema).max(MAX_LISTED),
  notes: z.array(ControlNoteSchema).max(MAX_LISTED),
  /** New sessions would start without permission prompts, or with hooks off (ADR 0137). */
  launchUnprompted: z.boolean(),
  auditHealthy: z.boolean(),
  /** Sign-in links made since the instance started, so that a person sees one that they did not ask for. */
  accessCodes: z.strictObject({ lastAt: NullableIsoTimeSchema, count: CountSchema }),
  generatedAt: IsoTimeSchema,
};

export const ControlViewSchema = z.strictObject(viewShape);
export type ControlView = z.infer<typeof ControlViewSchema>;

/** The `control` frame of the terminal event feed: latest wins (a client keeps only the newest `version`). */
export const ControlEventSchema = z.strictObject({ version: CountSchema, ...viewShape });
export type ControlEvent = z.infer<typeof ControlEventSchema>;

export const CONTROL_READINESS = ['ready', 'busy', 'blocked', 'not_observable', 'ended'] as const;
export type ControlReadiness = (typeof CONTROL_READINESS)[number];

export const CONTROL_READINESS_REASONS = [
  'permission',
  'dialog',
  'elicitation',
  'agent_input',
  'not_linked',
  'no_registry',
  'no_evidence',
  'sources_disagree',
  'settling',
  'stale',
] as const;
export type ControlReadinessReason = (typeof CONTROL_READINESS_REASONS)[number];

/** Whether a session can take a prompt, and the evidence class it rests on. `ready` never says "completed". */
export const ControlStateBriefSchema = z.strictObject({
  readiness: z.enum(CONTROL_READINESS),
  reason: z.enum(CONTROL_READINESS_REASONS).nullable(),
  lifecycle: LifecycleStateSchema.nullable(),
  rule: z.string().max(32).nullable(),
  basis: StateAssessmentSchema.shape.basis.nullable(),
  confidence: StateAssessmentSchema.shape.confidence.nullable(),
});
export type ControlStateBrief = z.infer<typeof ControlStateBriefSchema>;

export const ControlSessionViewSchema = z.strictObject({
  name: TerminalNameSchema,
  role: z.enum(['subject', 'child', 'named']),
  folder: FolderNameSchema,
  startedAt: IsoTimeSchema,
  state: ControlStateBriefSchema,
  note: NoteTextSchema.nullable(),
  lastPrompt: z.strictObject({ token: PromptTokenSchema, at: IsoTimeSchema }).nullable(),
});
export type ControlSessionView = z.infer<typeof ControlSessionViewSchema>;

// ---- the audit -------------------------------------------------------------------------------------------------------------

/** What an audit line can be about: the operations of an agent first, then what a person or the app does. */
export const AUDIT_VERBS = [
  'auth',
  'whoami',
  'ls',
  'spawn',
  'prompt',
  'wait',
  'result',
  'interrupt',
  'kill',
  'note',
  'mode',
  'pause',
  'resume',
  'grant_create',
  'grant_revoke',
  'grant_expire',
  'take_over',
  'access_code',
] as const;
export type AuditVerb = (typeof AUDIT_VERBS)[number];

/** One line of the audit: metadata only. No field can hold a prompt, a result, a note, a path or a secret. */
export const ControlAuditLineSchema = z.strictObject({
  v: z.literal(1),
  seq: CountSchema,
  t: IsoTimeSchema,
  grant: GrantIdSchema.nullable(),
  label: GrantLabelSchema.nullable(),
  subject: TerminalNameSchema.nullable(),
  verb: z.enum(AUDIT_VERBS),
  session: TerminalNameSchema.nullable(),
  /** `ok` or a code. */
  outcome: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  /** The size of a prompt. */
  bytes: CountSchema.nullable(),
  /** A keyed fingerprint of a prompt; the key lives in memory only. */
  fp: HexSchema.nullable(),
  /** How many calls the line stands for: read-only and refused calls are counted per grant, verb, outcome and minute. */
  count: z.number().int().min(1),
  /** The start of the SHA-256 of the line before, so that a removed line shows; `null` on the first line of a log. */
  prev: HexSchema.nullable(),
});
export type ControlAuditLine = z.infer<typeof ControlAuditLineSchema>;

// ---- the routes of a person (session cookie) --------------------------------------------------------------------------------

export const ControlSetModeBodySchema = z.strictObject({ mode: z.enum(['on', 'off']) });
export type ControlSetModeBody = z.infer<typeof ControlSetModeBodySchema>;

export const ControlCreateGrantBodySchema = z.strictObject({
  label: GrantLabelSchema,
  verbs: VerbsSchema.refine((verbs) => new Set(verbs).size === verbs.length, { error: 'A verb is listed once' }),
  /** Project keys of the folder list, never paths. */
  folders: z.array(ProjectIdSchema).max(CONTROL_LIMITS.grantFoldersMax),
  named: z.array(TerminalNameSchema).max(CONTROL_LIMITS.grantNamedMax),
  ttlSeconds: z.number().int().min(CONTROL_LIMITS.scriptTtlSeconds.min).max(CONTROL_LIMITS.scriptTtlSeconds.max),
  budgets: GrantBudgetsSchema,
  allowUnpromptedChildren: z.boolean(),
});
export type ControlCreateGrantBody = z.infer<typeof ControlCreateGrantBodySchema>;

/** The one answer that carries the bearer. */
export const ControlCreateGrantResponseSchema = z.strictObject({
  grant: GrantViewSchema,
  bearer: z.string().regex(CONTROL_BEARER_RE),
});

export const ControlGrantParamsSchema = z.strictObject({ id: GrantIdSchema });
export const ControlRevokeGrantResponseSchema = z.strictObject({ id: GrantIdSchema });
export const ControlTakeOverResponseSchema = z.strictObject({ name: TerminalNameSchema, grants: CountSchema });

export const ControlAuditQuerySchema = z.strictObject({
  limit: intString(1, CONTROL_LIMITS.auditTailMax).default(50),
});
export const ControlAuditResponseSchema = z.strictObject({
  lines: z.array(ControlAuditLineSchema).max(CONTROL_LIMITS.auditTailMax),
  total: CountSchema,
});

// ---- the routes of an agent (bearer of a grant) -----------------------------------------------------------------------------

export const ControlWhoamiResponseSchema = z.strictObject({
  mode: ControlModeSchema,
  grant: GrantViewSchema.pick({
    id: true,
    label: true,
    kind: true,
    subject: true,
    verbs: true,
    budgets: true,
    used: true,
    expiresAt: true,
    idleExpiresAt: true,
  }),
  launchUnprompted: z.boolean(),
  /** False while this build may not type prompts. */
  promptsEnabled: z.boolean(),
});

export const ControlSessionsResponseSchema = z.strictObject({
  sessions: z.array(ControlSessionViewSchema).max(MAX_LISTED),
});

export const ControlSpawnBodySchema = z.strictObject({
  folder: FolderPathSchema.optional(),
  prompt: PromptTextSchema.optional(),
});
export type ControlSpawnBody = z.infer<typeof ControlSpawnBodySchema>;

export const ControlSpawnResponseSchema = z.strictObject({
  name: TerminalNameSchema,
  folder: FolderNameSchema,
  state: ControlStateBriefSchema,
  /** False when the new session was not ready in time: nothing was typed, the session stays. */
  startedReady: z.boolean(),
  prompt: z.strictObject({ token: PromptTokenSchema, submittedAt: IsoTimeSchema }).nullable(),
});
export type ControlSpawnResponse = z.infer<typeof ControlSpawnResponseSchema>;

export const ControlPromptBodySchema = z.strictObject({
  text: PromptTextSchema,
  /** A repeated key within a short time answers the first result and types nothing. */
  key: z.string().regex(IDEMPOTENCY_KEY_RE).optional(),
});
export type ControlPromptBody = z.infer<typeof ControlPromptBodySchema>;

export const ControlPromptResponseSchema = z.strictObject({
  token: PromptTokenSchema,
  submittedAt: IsoTimeSchema,
  state: ControlStateBriefSchema,
  duplicate: z.boolean(),
});
export type ControlPromptResponse = z.infer<typeof ControlPromptResponseSchema>;

/** What a wait can be asked to end on. */
export const CONTROL_WAIT_UNTILS = ['ready', 'blocked', 'ended'] as const;
export const CONTROL_WAIT_OUTCOMES = ['ready', 'blocked', 'ended', 'timeout', 'replaced'] as const;
export type ControlWaitOutcome = (typeof CONTROL_WAIT_OUTCOMES)[number];

export const ControlWaitQuerySchema = z.strictObject({
  after: PromptTokenSchema.optional(),
  /** Absent: all of them. */
  until: csvOf(z.enum(CONTROL_WAIT_UNTILS), CONTROL_WAIT_UNTILS.length).optional(),
  timeoutMs: intString(CONTROL_LIMITS.waitMinMs, CONTROL_LIMITS.waitMaxMs).default(CONTROL_LIMITS.waitDefaultMs),
});
export type ControlWaitQuery = z.output<typeof ControlWaitQuerySchema>;

export const ControlWaitResponseSchema = z.strictObject({
  outcome: z.enum(CONTROL_WAIT_OUTCOMES),
  state: ControlStateBriefSchema,
  turn: PromptTokenSchema.nullable(),
  /** Phrases of the monitor, never transcript text. */
  evidence: z.array(z.string().max(500)).max(3),
  elapsedMs: CountSchema,
});
export type ControlWaitResponse = z.infer<typeof ControlWaitResponseSchema>;

export const ControlResultQuerySchema = z.strictObject({
  turn: z.union([z.literal('last'), PromptTokenSchema]).default('last'),
});

export const ControlResultResponseSchema = z.strictObject({
  /** A label the client keeps: the text comes from a transcript and can carry instructions of anybody. */
  trust: z.literal('untrusted-transcript-text'),
  turn: PromptTokenSchema.nullable(),
  text: z
    .string()
    .max(CONTROL_LIMITS.resultMaxBytes)
    .refine((text) => utf8Length(text) <= CONTROL_LIMITS.resultMaxBytes, { error: 'A result is too large' }),
  truncated: z.boolean(),
  complete: z.boolean(),
  toolCalls: CountSchema,
  errors: CountSchema,
  tokens: z.strictObject({ delta: CountSchema.nullable(), lowerBound: z.boolean() }),
  matched: z.enum(['fingerprint', 'time']).nullable(),
  startedAt: NullableIsoTimeSchema,
  endedAt: NullableIsoTimeSchema,
});
export type ControlResultResponse = z.infer<typeof ControlResultResponseSchema>;

export const ControlInterruptResponseSchema = z.strictObject({
  name: TerminalNameSchema,
  sent: z.boolean(),
  /** `idle`: no turn was running, nothing was sent. */
  reason: z.enum(['sent', 'idle']),
});

export const ControlKillResponseSchema = z.strictObject({ name: TerminalNameSchema });

export const ControlNoteBodySchema = z.strictObject({
  text: NoteTextSchema,
  ttlSeconds: z.number().int().min(1).max(CONTROL_LIMITS.noteTtlSeconds.max).optional(),
});
export type ControlNoteBody = z.infer<typeof ControlNoteBodySchema>;

export const ControlNoteResponseSchema = z.strictObject({ name: TerminalNameSchema, expiresAt: IsoTimeSchema });
