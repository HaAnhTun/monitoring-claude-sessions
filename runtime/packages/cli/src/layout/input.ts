// How text and operations come in (ADR 0129): `--op`, `--ops-file` and standard input. There are three channels because
// Windows PowerShell 5.1 and cmd remove the double quotes of an argument, so `{"op":"hide"}` arrives as `{op:hide}`; a file
// or a pipe is never mangled. Every read has a byte limit and takes plain files only; nothing read is ever executed.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { McsError } from '@mcs/shared';
import {
  LayoutIdSchema,
  MAX_OPS_PER_BATCH,
  OPS_BODY_MAX_BYTES,
  parseLayoutOp,
  type Finding,
  type LayoutOp,
} from '@mcs/shared/layout';
import { z } from 'zod';

export type TextRead =
  { readonly kind: 'ok'; readonly text: string } | { readonly kind: 'absent' | 'not_file' | 'too_large' | 'not_utf8' };

/** `-` is standard input. A test passes its own stream. */
export type Stdin = () => AsyncIterable<Buffer | string>;

const realStdin: Stdin = () => process.stdin;

async function collect(stream: AsyncIterable<Buffer | string>, maxBytes: number): Promise<TextRead> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    size += bytes.length;
    if (size > maxBytes) return { kind: 'too_large' };
    chunks.push(bytes);
  }
  try {
    // the decoder drops a byte order mark
    return { kind: 'ok', text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) };
  } catch {
    return { kind: 'not_utf8' };
  }
}

/** The text of `source` (a file, or `-`), at most `maxBytes`. */
export async function readInputText(source: string, maxBytes: number, stdin: Stdin = realStdin): Promise<TextRead> {
  if (source === '-') return collect(stdin(), maxBytes);
  try {
    // a device or a pipe has no end; only a file is read
    if (!(await stat(source)).isFile()) return { kind: 'not_file' };
    return await collect(createReadStream(source), maxBytes);
  } catch {
    return { kind: 'absent' };
  }
}

export type LayoutRef = { readonly kind: 'id'; readonly id: string } | { readonly kind: 'file'; readonly path: string };

/** What an argument names: a layout id when it has the shape of one (write `./name` for such a file), else a file. */
export function layoutRefOf(text: string): LayoutRef {
  return LayoutIdSchema.safeParse(text).success ? { kind: 'id', id: text } : { kind: 'file', path: path.resolve(text) };
}

const STRIPPED = /^\s*[[{][\s[{]*[A-Za-z_][\w-]*\s*:/;

/** JSON whose double quotes a shell removed: it has the shape of an object and no quote at all. */
export function looksStripped(text: string): boolean {
  return !text.includes('"') && STRIPPED.test(text);
}

const STRIPPED_HINT =
  'the shell removed the double quotes (Windows PowerShell 5.1 and cmd do); write the ops to a file and pass --ops-file FILE, or pipe them with --ops-file -';

const usage = (message: string, hint?: string): McsError =>
  new McsError('USAGE', message, hint === undefined ? {} : { hint });

function jsonOf(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // the message of the parser may quote the text, so none of it is repeated
    throw usage(`${what} is not valid JSON`, looksStripped(text) ? STRIPPED_HINT : undefined);
  }
}

const tooLarge = (what: string): McsError => usage(`${what} is larger than ${String(OPS_BODY_MAX_BYTES)} bytes`);

export interface OpsInput {
  /** Every `--op`. */
  readonly ops: readonly string[];
  /** `--ops-file`: a file, or `-`. */
  readonly opsFile?: string | undefined;
}

/** The two shapes of `--ops-file`; each operation is checked on its own. */
const OpsFileSchema = z.union([z.array(z.unknown()), z.strictObject({ ops: z.array(z.unknown()) })]);

async function rawOps(input: OpsInput, stdin: Stdin): Promise<readonly unknown[]> {
  const { ops, opsFile } = input;
  if (opsFile === undefined) {
    if (ops.length === 0) throw usage('give the operations with --op or --ops-file');
    return ops.map((text) => {
      if (Buffer.byteLength(text, 'utf8') > OPS_BODY_MAX_BYTES) throw tooLarge('--op');
      return jsonOf(text, '--op');
    });
  }
  if (ops.length > 0) throw usage('--op cannot be combined with --ops-file');
  const read = await readInputText(opsFile, OPS_BODY_MAX_BYTES, stdin);
  if (read.kind === 'too_large') throw tooLarge('--ops-file');
  if (read.kind === 'not_utf8') throw usage('--ops-file is not UTF-8 text');
  if (read.kind !== 'ok') throw usage('--ops-file cannot be read');
  const parsed = OpsFileSchema.safeParse(jsonOf(read.text, '--ops-file'));
  if (!parsed.success) throw usage('--ops-file holds an array of ops, or {"ops": [...]}');
  return Array.isArray(parsed.data) ? parsed.data : parsed.data.ops;
}

export type OpsResult =
  { readonly ok: true; readonly ops: LayoutOp[] } | { readonly ok: false; readonly findings: Finding[] };

/**
 * The operations of a command line. A wrong use (no JSON, both channels, a size over the limit) is a usage error; an
 * operation that the vocabulary refuses is a finding.
 */
export async function readOps(input: OpsInput, stdin: Stdin = realStdin): Promise<OpsResult> {
  const raw = await rawOps(input, stdin);
  if (raw.length === 0) throw usage('there is no operation to apply');
  if (raw.length > MAX_OPS_PER_BATCH) throw usage(`at most ${String(MAX_OPS_PER_BATCH)} operations in one request`);
  const ops: LayoutOp[] = [];
  const findings: Finding[] = [];
  raw.forEach((value, index) => {
    const parsed = parseLayoutOp(value, index);
    if (parsed.ok) ops.push(parsed.value);
    else findings.push(...parsed.findings);
  });
  return findings.length === 0 ? { ok: true, ops } : { ok: false, findings };
}
