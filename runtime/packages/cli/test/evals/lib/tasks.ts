// The eval tasks (design G3 5.3, as amended): one JSON file per task under `tasks/`, the texts a task shows the model under
// `canned/`. The paper trial reads `paper` and `expect`; the live suite (CAW-133) extends the same files.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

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

export const EvalTaskSchema = z.strictObject({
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
