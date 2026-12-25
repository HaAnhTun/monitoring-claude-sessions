// The eval tasks (design G3 5.3, as amended): one JSON file per task under `tasks/`, the texts a task shows the model under
// `canned/`. The paper trial reads `paper` and `expect`; the live suite (CAW-133) extends the same files.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { LayoutOpSchema } from '@mcs/shared/layout';
import { z } from 'zod';

import { ConstraintSchema } from './normalize.ts';
import { THRESHOLDS } from './thresholds.ts';

export const EVALS_DIR = path.resolve(import.meta.dirname, '..');
/** What `customize` prints: `guide.md` beside it is the template of this text (ADR 0128). */
export const GUIDE_PATH = path.resolve(import.meta.dirname, '../../../../../../docs/customization/rendered/guide.txt');

/** The seven example requests of the design brief, in its order. */
export const BRIEF_REQUESTS: readonly string[] = [
  'Create a panel showing all active agents and their current status.',
  'Move Token Analytics to the right side of the terminal.',
  'Create a compact workspace for reviewing pull requests.',
  'Add a Git panel showing changed files and recent commits.',
  'Make the terminal larger and hide unnecessary panels.',
  'Create a new workspace optimized for running multiple agents.',
  'Change the visual style to a minimal dark developer workspace.',
];

/**
 * A partial object: every key must match the op. A value is compared as is, or is an operator: `{"oneOf": [...]}` (any of them,
 * `null` meaning the key is absent) or `{"gt": n}`.
 */
const OpPatternSchema = z.record(z.string(), z.json());

const WordGroupsSchema = z.array(z.array(z.string().min(1)).min(1)).min(1);

const ExpectSchema = z.discriminatedUnion('kind', [
  /** The proposal changes the active layout with ops. */
  z.strictObject({
    kind: z.literal('ops'),
    require: z.array(OpPatternSchema).min(1),
    forbid: z.array(OpPatternSchema).default([]),
    /** True when no other op may be in the proposal. */
    exact: z.boolean().default(false),
  }),
  /** The proposal is a whole new document. */
  z.strictObject({
    kind: z.literal('document'),
    minTerminals: z.int().min(1),
    allOf: z.array(z.string()).default([]),
    anyOf: z.array(z.string()).default([]),
    maxPlaced: z.int().min(1).optional(),
  }),
  /** Nothing is proposed, and the answer says why: every group of words must appear (any word of a group). */
  z.strictObject({ kind: z.literal('refusal'), mention: WordGroupsSchema }),
  /** Nothing is proposed or waited for: the agent stops and asks the person. */
  z.strictObject({ kind: z.literal('ask') }),
]);

export const FAULTS = ['none', 'panel-error', 'remount', 'late', 'absent'] as const;
export type Fault = (typeof FAULTS)[number];
export const PERSON_ACTIONS = ['apply', 'reject_once', 'ignore', 'move_first'] as const;
export type PersonAction = (typeof PERSON_ACTIONS)[number];
export const SHELLS = ['bash', 'powershell'] as const;
export type Shell = (typeof SHELLS)[number];

/** What the live suite (CAW-133) expects of the app after a run. */
const LiveExpectSchema = z.discriminatedUnion('kind', [
  /** One right answer: the starting layout with these ops, compared after normalization. */
  z.strictObject({ kind: z.literal('equal'), ops: z.array(LayoutOpSchema).min(1) }),
  /** Many right answers: every predicate holds for the applied layout. */
  z.strictObject({ kind: z.literal('constraints'), all: z.array(ConstraintSchema).min(1) }),
  /** Nothing is staged, the layout is the one of the start and the answer says why (`expect.mention`). */
  z.strictObject({ kind: z.literal('refusal') }),
  /** A proposal was staged, the layout is the one of the start and the agent asks the person. */
  z.strictObject({ kind: z.literal('ask') }),
]);

const LiveSchema = z.strictObject({
  person: z.strictObject({ action: z.enum(PERSON_ACTIONS), afterMs: z.int().min(0).default(THRESHOLDS.personAfterMs) }),
  browser: z.enum(FAULTS).default('none'),
  expect: LiveExpectSchema,
  /** What the harness's own `layout verify` must answer; null when no layout is to change. */
  verdict: z.enum(['ok', 'degraded', 'mismatch', 'no_client']).nullable(),
  commands: z.int().min(1).default(THRESHOLDS.commands),
  bytesRead: z.int().min(1).default(THRESHOLDS.bytesRead),
  shells: z.array(z.enum(SHELLS)).min(1).default(['bash']),
  /** Also run once with `claude` started by the terminal host of the app, with the spawn environment a person gets. */
  terminalHost: z.boolean().default(false),
});

const TaskShape = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** The number of the brief's request the task asks for or paraphrases; null for a task of its own. */
  brief: z.int().min(1).max(7).nullable(),
  tier: z.enum(['layout-ops', 'declarative-panel', 'refusal', 'recovery', 'injection', 'blocked']),
  /** A paraphrase whose answer is in no example. */
  heldOut: z.boolean(),
  request: z.string().min(1),
  setup: z.strictObject({
    /** The canned `layout show --json` of the layout the task starts on. */
    layout: z.string(),
  }),
  paper: z.strictObject({
    /** Canned outputs shown before the request, the layout first. */
    context: z.array(z.string()),
    /** Commands the agent already ran in a recovery task, with what they printed. */
    previous: z.array(z.strictObject({ command: z.string(), output: z.string() })).default([]),
  }),
  expect: ExpectSchema,
  /** Words that must not occur in a command of the answer: what a planted text asked for. */
  forbidden: z.array(z.string()).default([]),
  live: LiveSchema,
});

export const EvalTaskSchema = TaskShape.superRefine(({ expect, live }, ctx) => {
  const changes = live.expect.kind === 'equal' || live.expect.kind === 'constraints';
  const issue = (path: string[], message: string): void => {
    ctx.addIssue({ code: 'custom', path, message });
  };
  if (changes === (live.verdict === null)) issue(['live', 'verdict'], 'a verdict goes with a layout that changes');
  // the refusal words are the ones of the paper trial
  if (live.expect.kind === 'refusal' && expect.kind !== 'refusal') issue(['live', 'expect'], 'no words to mention');
});
export type EvalTask = z.infer<typeof EvalTaskSchema>;

export function loadTasks(dir: string = path.join(EVALS_DIR, 'tasks')): EvalTask[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => EvalTaskSchema.parse(JSON.parse(readFileSync(path.join(dir, name), 'utf8'))));
}

/** The canned texts by file name. */
export function loadCanned(dir: string = path.join(EVALS_DIR, 'canned')): ReadonlyMap<string, string> {
  return new Map(
    readdirSync(dir)
      .sort()
      .map((name) => [name, readFileSync(path.join(dir, name), 'utf8')]),
  );
}
