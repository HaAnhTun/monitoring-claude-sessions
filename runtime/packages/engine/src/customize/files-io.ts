// The typed layer over `fs.ts` (ADR 0121): what each file of the store holds, what the store says about a file it cannot
// use, and the errors of the store. Nothing here logs a path or a content, and no error message carries one.
import { createHash, randomBytes } from 'node:crypto';

import {
  ActivePointerSchema,
  LAYOUT_MAX_BYTES,
  RevisionSchema,
  TRASH_KEEP,
  formatLayout,
  jsonShapeFindings,
  layoutHashInput,
  makeFinding,
  normalizeLayout,
  parseLayoutText,
  type ActivePointer,
  type Finding,
  type LayoutDocument,
  type Revision,
} from '@mcs/shared/layout';
import path from 'node:path';

import type { CustomizeFs, FsRead } from './fs.ts';
import {
  TEMP_FILE_RE,
  historyFileName,
  layoutFileName,
  layoutIdOfFile,
  parseHistoryFileName,
  trashAgeKey,
  trashFileName,
  type CustomizePaths,
  type HistoryName,
} from './paths.ts';

export const CUSTOMIZE_ERROR_CODES = [
  'layout_disabled',
  'layout_invalid',
  'layout_not_found',
  'layout_stale',
  'proposal_not_found',
  'proposal_stale',
  'proposal_limit',
  'schema_newer',
  'state_unwritable',
  'layout_busy',
  'slots_full',
] as const;
export type CustomizeErrorCode = (typeof CUSTOMIZE_ERROR_CODES)[number];

/** The message names the code only: a path or a content never enters an error message. */
export class CustomizeError extends Error {
  readonly code: CustomizeErrorCode;
  readonly findings: readonly Finding[] | undefined;

  constructor(code: CustomizeErrorCode, findings?: readonly Finding[], cause?: unknown) {
    super(`customize error: ${code}`, cause === undefined ? undefined : { cause });
    this.name = 'CustomizeError';
    this.code = code;
    this.findings = findings;
  }
}

/** `sha256:` over the canonical form; `shared` has no `node:crypto`. */
export function layoutHashOf(doc: LayoutDocument): string {
  return `sha256:${createHash('sha256').update(layoutHashInput(doc), 'utf8').digest('hex')}`;
}

/**
 * A file as the store sees it. `corrupt` and `newer` files were read, so their bytes are there; `newer` is a schema of a
 * later version, which is never written over.
 */
export type Stored<T> =
  | { readonly state: 'ok'; readonly value: T; readonly bytes: Buffer }
  | { readonly state: 'absent' | 'link' | 'too_large' | 'unreadable' }
  | { readonly state: 'corrupt' | 'newer'; readonly bytes: Buffer; readonly findings: readonly Finding[] };

const POINTER_MAX_BYTES = 4_096;
/** A revision is compact JSON: the document and a few fields around it. */
const REVISION_MAX_BYTES = LAYOUT_MAX_BYTES + 4_096;
/** A read that found another file at the open than at the look is tried again this often (an atomic replace). */
const CHANGED_RETRIES = 3;

type Parsed<T> =
  { readonly state: 'ok'; readonly value: T } | { readonly state: 'corrupt' | 'newer'; readonly findings: Finding[] };

const broken = (state: 'corrupt' | 'newer', ...findings: Finding[]): Parsed<never> => ({ state, findings });

const isNewer = (schema: unknown, family: string): boolean => {
  const version = typeof schema === 'string' ? new RegExp(`^${family}/([1-9]\\d{0,8})$`).exec(schema)?.[1] : undefined;
  return version !== undefined && Number(version) > 1;
};

const property = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;

function textOf(bytes: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The shape guard of an engine file. A layout document inside it is scanned on its own and the record around it without it,
 * so the document has the limits it had when it was accepted, not one level and a few values less.
 */
function shapeOf(raw: unknown, layoutAt: string | undefined): Finding[] {
  if (layoutAt === undefined || typeof raw !== 'object' || raw === null || !Object.hasOwn(raw, layoutAt)) {
    return jsonShapeFindings(raw);
  }
  return [
    ...jsonShapeFindings({ ...raw, [layoutAt]: null }),
    ...jsonShapeFindings(property(raw, layoutAt)).map((finding) => ({
      ...finding,
      path: `/${layoutAt}${finding.path}`,
    })),
  ];
}

/** One engine file: strict JSON of a known schema. `layoutAt` names where a layout document sits inside it. */
function parseRecord<T>(
  bytes: Buffer,
  family: string,
  schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } },
  layoutAt?: string,
): Parsed<T> {
  try {
    const text = textOf(bytes);
    if (text === null) return broken('corrupt', makeFinding('layout_syntax', ''));
    const raw: unknown = JSON.parse(text);
    const shape = shapeOf(raw, layoutAt);
    if (shape.length > 0) return broken('corrupt', ...shape);
    const inner = layoutAt === undefined ? undefined : property(property(raw, layoutAt), 'schema');
    if (isNewer(property(raw, 'schema'), family) || isNewer(inner, 'caw\\.layout')) {
      return broken('newer', makeFinding('schema_newer', '/schema'));
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? { state: 'ok', value: parsed.data } : broken('corrupt', makeFinding('layout_schema', ''));
  } catch (error) {
    return broken('corrupt', makeFinding(error instanceof RangeError ? 'json_too_deep' : 'layout_syntax', ''));
  }
}

function parseWorkingCopy(bytes: Buffer, id: string): Parsed<LayoutDocument> {
  const text = textOf(bytes);
  if (text === null) return broken('corrupt', makeFinding('layout_syntax', ''));
  const result = parseLayoutText(text);
  if (result.ok) {
    return result.doc.id === id
      ? { state: 'ok', value: result.doc }
      : broken('corrupt', makeFinding('id_mismatch', '/id'));
  }
  const newer = result.findings.some((finding) => finding.code === 'schema_newer');
  return broken(newer ? 'newer' : 'corrupt', ...result.findings);
}

export interface FilesIoOptions {
  readonly fs: CustomizeFs;
  readonly paths: CustomizePaths;
}

export interface FilesIo {
  readonly paths: CustomizePaths;
  /** `state_unwritable` when a folder of the store is a link: nothing is written through one. */
  assertFolders(): Promise<void>;
  readPointer(): Promise<Stored<ActivePointer>>;
  /** The revision files by name, the highest number first. */
  listRevisions(): Promise<HistoryName[]>;
  readRevision(name: string): Promise<Stored<Revision>>;
  /** The ids of the working copies, sorted. */
  listLayoutIds(): Promise<string[]>;
  readLayout(id: string): Promise<Stored<LayoutDocument>>;
  writePointer(pointer: ActivePointer): Promise<void>;
  writeRevision(revision: Revision): Promise<void>;
  writeLayout(doc: LayoutDocument): Promise<void>;
  removeRevision(name: string): Promise<void>;
  /** The names in a folder of the store; none for a folder that is absent or a link. */
  listFolder(folder: string): Promise<string[]>;
  /** A record of a known schema, read like every file of the store. `layoutAt` names where a layout sits inside it. */
  readRecord<T>(
    file: string,
    maxBytes: number,
    family: string,
    schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } },
    layoutAt?: string,
  ): Promise<Stored<T>>;
  /** Keeps the first unreadable pointer as `active.json.bad`. */
  keepBadPointer(pointer: Stored<ActivePointer>): Promise<void>;
  /** Puts a copy of what a working copy holds into `trash/`. */
  copyToTrash(id: string, bytes: Uint8Array, nowMs: number): Promise<void>;
  /** Moves a working copy into `trash/`: the store never deletes what a person wrote. */
  moveToTrash(id: string, nowMs: number): Promise<void>;
  /** Removes the temporary files of writes that never finished. Only under the instance mutex. */
  sweepTemporaries(): Promise<void>;
}

export function createFilesIo({ fs, paths }: FilesIoOptions): FilesIo {
  const stateOf = async (folder: string): Promise<'ok' | 'absent' | 'link'> => {
    const root = await fs.dirState(paths.dir);
    if (root !== 'ok') return root;
    return folder === paths.dir ? root : fs.dirState(folder);
  };

  async function readBytes(file: string, maxBytes: number): Promise<FsRead> {
    const folder = path.dirname(file);
    const before = await stateOf(folder);
    if (before !== 'ok') return { kind: before };
    let result = await fs.read(file, maxBytes);
    for (let attempt = 0; result.kind === 'changed' && attempt < CHANGED_RETRIES; attempt += 1) {
      result = await fs.read(file, maxBytes);
    }
    // a folder that was swapped for a link while the file was read
    return (await stateOf(folder)) === 'link' ? { kind: 'link' } : result;
  }

  async function read<T>(file: string, maxBytes: number, parse: (bytes: Buffer) => Parsed<T>): Promise<Stored<T>> {
    const raw = await readBytes(file, maxBytes);
    if (raw.kind !== 'ok') return { state: raw.kind === 'changed' ? 'link' : raw.kind };
    const parsed = parse(raw.bytes);
    return { ...parsed, bytes: raw.bytes };
  }

  const listed = async (folder: string): Promise<string[]> => ((await stateOf(folder)) === 'ok' ? fs.list(folder) : []);

  const layoutFile = (id: string): string => path.join(paths.layouts, layoutFileName(id));
  const newTrashFile = (id: string, nowMs: number): string =>
    path.join(paths.trash, trashFileName(id, nowMs, randomBytes(4).toString('hex')));

  /** Tidying: a file that is held open stays until the next time, and never stops a change. */
  const discard = (file: string): Promise<void> => fs.remove(file).catch(() => undefined);

  async function pruneTrash(): Promise<void> {
    const kept = (await listed(paths.trash))
      .flatMap((name) => {
        const age = trashAgeKey(name);
        return age === null ? [] : [{ name, age }];
      })
      .sort((a, b) => (a.age < b.age ? 1 : -1));
    for (const { name } of kept.slice(TRASH_KEEP)) await discard(path.join(paths.trash, name));
  }

  return {
    paths,
    listFolder: listed,
    readRecord: (file, maxBytes, family, schema, layoutAt) =>
      read(file, maxBytes, (bytes) => parseRecord(bytes, family, schema, layoutAt)),
    async assertFolders() {
      for (const folder of [paths.dir, paths.layouts, paths.history, paths.trash, paths.proposals]) {
        if ((await stateOf(folder)) === 'link') throw new CustomizeError('state_unwritable');
      }
    },
    readPointer: () =>
      read(paths.active, POINTER_MAX_BYTES, (bytes) => parseRecord(bytes, 'caw\\.active', ActivePointerSchema)),
    async listRevisions() {
      return (await listed(paths.history))
        .flatMap((name) => parseHistoryFileName(name) ?? [])
        .sort((a, b) => b.seq - a.seq || (a.name < b.name ? 1 : -1));
    },
    readRevision: (name) =>
      read(path.join(paths.history, name), REVISION_MAX_BYTES, (bytes) =>
        parseRecord(bytes, 'caw\\.revision', RevisionSchema, 'doc'),
      ),
    async listLayoutIds() {
      return (await listed(paths.layouts)).flatMap((name) => layoutIdOfFile(name) ?? []).sort();
    },
    readLayout: (id) => read(layoutFile(id), LAYOUT_MAX_BYTES, (bytes) => parseWorkingCopy(bytes, id)),
    writePointer: (pointer) => fs.writeAtomic(paths.active, `${JSON.stringify(pointer, null, 2)}\n`),
    writeRevision: (revision) =>
      fs.writeAtomic(
        path.join(paths.history, historyFileName(revision.seq, revision.hash)),
        `${JSON.stringify({ ...revision, doc: normalizeLayout(revision.doc) })}\n`,
      ),
    writeLayout: (doc) => fs.writeAtomic(layoutFile(doc.id), formatLayout(doc)),
    removeRevision: (name) => fs.remove(path.join(paths.history, name)),
    async keepBadPointer(pointer) {
      const copy = `${paths.active}.bad`;
      if (pointer.state === 'corrupt') await fs.keepCopy(copy, pointer.bytes);
      // too large to be read: the file itself is moved aside, unless a copy is kept already
      if (pointer.state === 'too_large' && !(await fs.list(paths.dir)).includes(path.basename(copy))) {
        await fs.move(paths.active, copy);
      }
    },
    async copyToTrash(id, bytes, nowMs) {
      await fs.keepCopy(newTrashFile(id, nowMs), bytes);
      await pruneTrash();
    },
    async moveToTrash(id, nowMs) {
      await fs.move(layoutFile(id), newTrashFile(id, nowMs));
      await pruneTrash();
    },
    async sweepTemporaries() {
      for (const folder of [paths.dir, paths.layouts, paths.history, paths.trash, paths.proposals]) {
        for (const name of await listed(folder)) {
          if (TEMP_FILE_RE.test(name)) await discard(path.join(folder, name));
        }
      }
    },
  };
}
