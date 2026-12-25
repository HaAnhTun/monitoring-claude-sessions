// What `layout propose` asks the store to stage (ADR 0129). One change comes from exactly one source: operations (`--op`,
// `--ops-file`), a whole document (`--doc`) or a shipped example (`--example`). The candidate is made and judged here, with
// the same pure functions the store uses, so that every finding is printed and an error stages nothing at all. The store
// judges again under its lock: what it applies to may have moved since this read.
import path from 'node:path';

import type { OpContext } from '@mcs/engine';
import type { ProposeInput } from '@mcs/engine/customize';
import { McsError } from '@mcs/shared';
import {
  ASSUMPTIONS_MAX,
  ASSUMPTION_MAX_CHARS,
  AssumptionTextSchema,
  LAYOUT_MAX_BYTES,
  LayoutIdSchema,
  REQUEST_MAX_CHARS,
  RequestTextSchema,
  applyOps,
  isPlainObject,
  makeFinding,
  parseLayoutOp,
  parseLayoutText,
  validateLayout,
  type Finding,
  type LayoutDocument,
  type LayoutOp,
} from '@mcs/shared/layout';

import { autofix, type Judged } from './autofix.ts';
import { readInputText, readOps, type Stdin } from './input.ts';
import { PANEL_TYPES, type LayoutOps, type LayoutState } from './ops-port.ts';

export interface ChangeSource {
  readonly ops: readonly string[];
  readonly opsFile?: string | undefined;
  readonly doc?: string | undefined;
  readonly example?: string | undefined;
  readonly fix: boolean;
}

export type Prepared =
  | { readonly kind: 'refused'; readonly findings: readonly Finding[]; readonly autofixed: readonly Finding[] }
  | {
      readonly kind: 'ready';
      /** Exactly one of `ops` and `doc`. */
      readonly input: Pick<ProposeInput, 'ops' | 'doc'>;
      readonly autofixed: readonly Finding[];
    };

const usage = (message: string, hint?: string): McsError =>
  new McsError('USAGE', message, hint === undefined ? {} : { hint });

/** The person's words and the agent's own decisions, within the limits of a proposal. */
export function checkWords(request: string | undefined, assumptions: readonly string[]): void {
  if (request !== undefined && !RequestTextSchema.safeParse(request).success) {
    throw usage(`--request is one line of at most ${String(REQUEST_MAX_CHARS)} characters, with no control characters`);
  }
  if (assumptions.length > ASSUMPTIONS_MAX) throw usage(`at most ${String(ASSUMPTIONS_MAX)} --assume`);
  if (assumptions.some((one) => !AssumptionTextSchema.safeParse(one).success)) {
    throw usage(
      `each --assume is one line of at most ${String(ASSUMPTION_MAX_CHARS)} characters, with no control characters`,
    );
  }
}

export function checkOneSource({ ops, opsFile, doc, example }: ChangeSource): void {
  const given = [
    ...(ops.length > 0 ? ['--op'] : []),
    ...(opsFile === undefined ? [] : ['--ops-file']),
    ...(doc === undefined ? [] : ['--doc']),
    ...(example === undefined ? [] : ['--example']),
  ];
  if (given.length !== 1) {
    const what =
      given.length === 0 ? 'give the change with one of' : `${given.join(' and ')} cannot be combined; use one of`;
    throw usage(`${what} --op, --ops-file, --doc or --example`);
  }
}

const hasErrors = (findings: readonly Finding[]): boolean => findings.some((finding) => finding.severity === 'error');

const refused = (findings: readonly Finding[], autofixed: readonly Finding[] = []): Prepared => ({
  kind: 'refused',
  findings,
  autofixed,
});

interface OpsCandidate {
  readonly ops: LayoutOp[];
  readonly doc: LayoutDocument;
}

/** The request `{ ops }`, applied to the layout; a fix of these findings points into that request. */
function judgeOps(base: LayoutDocument, value: unknown): Judged<OpsCandidate> {
  const raw: unknown = isPlainObject(value) ? value['ops'] : undefined;
  const ops: LayoutOp[] = [];
  const findings: Finding[] = [];
  const listed: readonly unknown[] = Array.isArray(raw) ? raw : [];
  for (const [index, one] of listed.entries()) {
    const parsed = parseLayoutOp(one, index);
    if (parsed.ok) ops.push(parsed.value);
    else findings.push(...parsed.findings);
  }
  if (findings.length > 0) return { findings, result: null };
  const applied = applyOps(base, ops, PANEL_TYPES);
  return applied.ok
    ? { findings: [], result: { ops, doc: applied.doc } }
    : { findings: applied.findings, result: null };
}

/** A document as it would be stored, then as the validator sees it. */
function judgeDocument(text: string, base: LayoutDocument): Judged<LayoutDocument> {
  const parsed = parseLayoutText(text);
  if (!parsed.ok) return { findings: parsed.findings, result: null };
  return { findings: validateLayout(parsed.doc, PANEL_TYPES, { base }), result: parsed.doc };
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** What a document with this id replaces: the applied layout, another one that is there, or else the applied one. */
async function baseOf(
  store: Pick<LayoutOps, 'read'>,
  ctx: OpContext,
  state: LayoutState,
  value: unknown,
): Promise<LayoutDocument> {
  const id: unknown = isPlainObject(value) ? value['id'] : undefined;
  const parsed = LayoutIdSchema.safeParse(id);
  if (!parsed.success || parsed.data === state.applied.id) return state.applied.document;
  const found = await store.read(ctx, parsed.data);
  return found.kind === 'ok' ? found.document : state.applied.document;
}

async function fromDocument(
  store: Pick<LayoutOps, 'read'>,
  ctx: OpContext,
  state: LayoutState,
  text: string,
  fix: boolean,
): Promise<Prepared> {
  const raw = jsonOf(text);
  const base = await baseOf(store, ctx, state, raw);
  // the text is judged first: it is the text that is guarded against a shape too deep to write again
  const written = judgeDocument(text, base);
  const fixable = fix && raw !== undefined && written.findings.some((finding) => finding.fix !== undefined);
  const judged = fixable
    ? autofix(raw, (value) => judgeDocument(JSON.stringify(value), base), true)
    : { ...written, autofixed: [] };
  if (judged.result === null || hasErrors(judged.findings)) return refused(judged.findings, judged.autofixed);
  return { kind: 'ready', input: { doc: judged.result }, autofixed: judged.autofixed };
}

async function documentText(source: string, what: string, stdin: Stdin | undefined): Promise<string | Finding> {
  const read = await readInputText(source, LAYOUT_MAX_BYTES, stdin);
  if (read.kind === 'ok') return read.text;
  if (read.kind === 'too_large') return makeFinding('layout_too_large', '');
  if (read.kind === 'not_utf8') return makeFinding('layout_syntax', '');
  throw new McsError('LAYOUT_NOT_FOUND', `${what} is not there or is not a file`);
}

/** The file of an example of the skill folder; the name is checked before it is near a path. */
function exampleFile(skillDir: string, name: string): string {
  if (!LayoutIdSchema.safeParse(name).success) throw usage('--example takes a name such as pr-review: [a-z][a-z0-9-]');
  return path.join(skillDir, 'examples', 'layouts', `${name}.json`);
}

async function fromOps(state: LayoutState, source: ChangeSource, stdin: Stdin | undefined): Promise<Prepared> {
  const read = await readOps({ ops: source.ops, opsFile: source.opsFile }, stdin);
  if (!read.ok) return refused(read.findings);
  const base = state.applied.document;
  const asked = autofix({ ops: read.ops }, (value) => judgeOps(base, value), source.fix);
  if (asked.result === null) return refused(asked.findings, asked.autofixed);

  const made = autofix(asked.result.doc, (value) => judgeDocument(JSON.stringify(value), base), source.fix);
  const autofixed = [...asked.autofixed, ...made.autofixed];
  if (made.result === null || hasErrors(made.findings)) return refused(made.findings, autofixed);
  // a repair of the result is not an operation: then the document itself is staged
  const input = made.autofixed.length === 0 ? { ops: asked.result.ops } : { doc: made.result };
  return { kind: 'ready', input, autofixed };
}

/** Reads the source and judges the candidate against the applied layout. Writes nothing. */
export async function prepareChange(
  store: Pick<LayoutOps, 'read'>,
  ctx: OpContext,
  state: LayoutState,
  source: ChangeSource,
  stdin?: Stdin,
): Promise<Prepared> {
  checkOneSource(source);
  const { doc, example, fix } = source;
  if (doc !== undefined) {
    const text = await documentText(doc, 'the --doc file', stdin);
    return typeof text === 'string' ? fromDocument(store, ctx, state, text, fix) : refused([text]);
  }
  if (example !== undefined) {
    const file = exampleFile(ctx.skillDir, example);
    const text = await documentText(file, `the example '${example}'`, stdin).catch((error: unknown) => {
      if (!(error instanceof McsError)) throw error;
      throw new McsError('LAYOUT_NOT_FOUND', `no example '${example}'`, {
        hint: 'list them with: customize catalog examples',
      });
    });
    return typeof text === 'string' ? fromDocument(store, ctx, state, text, fix) : refused([text]);
  }
  return fromOps(state, source, stdin);
}
