// The three channels of operations (ADR 0129): every shape of `--op` and `--ops-file`, standard input, the size limit and the
// detector of quotes a shell removed, with the strings Windows PowerShell 5.1 really passes on.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MAX_OPS_PER_BATCH, OPS_BODY_MAX_BYTES } from '@mcs/shared/layout';
import { afterAll, describe, expect, it } from 'vitest';

import { layoutRefOf, looksStripped, readInputText, readOps } from './input.ts';

const temp = mkdtempSync(path.join(os.tmpdir(), 'mcs-layout-input-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function fileOf(name: string, text: string | Uint8Array): string {
  const file = path.join(temp, name);
  writeFileSync(file, text);
  return file;
}

const pipe = (...chunks: (Buffer | string)[]) =>
  async function* () {
    await Promise.resolve();
    yield* chunks;
  };

const HIDE = { op: 'hide', panel: 'tokens' } as const;
const SHOW = { op: 'show', panel: 'tokens' } as const;

const refused = async (
  input: Parameters<typeof readOps>[0],
): Promise<{ message: string; hint: string | undefined }> => {
  const error = await readOps(input, pipe('[]')).then(
    () => null,
    (reason: unknown) => reason as { code: string; message: string; hint?: string },
  );
  expect(error?.code).toBe('USAGE');
  return { message: error?.message ?? '', hint: error?.hint };
};

describe('--op', () => {
  it('reads one operation per flag, in order', async () => {
    const result = await readOps({ ops: [JSON.stringify(HIDE), JSON.stringify(SHOW)] });
    expect(result).toEqual({ ok: true, ops: [HIDE, SHOW] });
  });

  it('gives an operation the vocabulary refuses as a finding', async () => {
    const result = await readOps({ ops: [JSON.stringify({ op: 'hide', panle: 'x' })] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.findings.map((finding) => finding.path)).toContain('/ops/0/panle');
  });

  it('names the shell that removed the quotes, with the strings it really passes on', async () => {
    for (const mangled of ['{op:hide}', '{op:hide,panel:tokens}', '{op:add,size:{weight:1}}', '{op:']) {
      expect(looksStripped(mangled), mangled).toBe(true);
      const { hint } = await refused({ ops: [mangled] });
      expect(hint).toContain('PowerShell 5.1');
      expect(hint).toContain('--ops-file');
    }
  });

  it('does not blame the shell for a plain typing mistake', async () => {
    for (const text of ['{"op":"hide",}', 'hide', '{ op }', '']) {
      expect(looksStripped(text), text).toBe(false);
      const { hint } = await refused({ ops: [text] });
      expect(hint).toBeUndefined();
    }
  });

  it('refuses no operation, more than the limit and one that is too long', async () => {
    await refused({ ops: [] });
    await refused({ ops: Array.from({ length: MAX_OPS_PER_BATCH + 1 }, () => JSON.stringify(HIDE)) });
    const long = await refused({ ops: [JSON.stringify({ op: 'hide', panel: 'x'.repeat(OPS_BODY_MAX_BYTES) })] });
    expect(long.message).toContain('larger than');
  });
});

describe('--ops-file', () => {
  it('reads an array, an object with ops, a byte order mark and standard input', async () => {
    const array = fileOf('array.json', JSON.stringify([HIDE, SHOW]));
    const wrapped = fileOf('wrapped.json', `${String.fromCharCode(0xfeff)}${JSON.stringify({ ops: [HIDE] })}\n`);
    expect(await readOps({ ops: [], opsFile: array })).toEqual({ ok: true, ops: [HIDE, SHOW] });
    expect(await readOps({ ops: [], opsFile: wrapped })).toEqual({ ok: true, ops: [HIDE] });
    const text = JSON.stringify([SHOW]);
    const piped = await readOps({ ops: [], opsFile: '-' }, pipe(text.slice(0, 5), Buffer.from(text.slice(5))));
    expect(piped).toEqual({ ok: true, ops: [SHOW] });
  });

  it('refuses both channels, a missing file, another shape, bytes that are not text and a file over the limit', async () => {
    const array = fileOf('one.json', JSON.stringify([HIDE]));
    expect((await refused({ ops: [JSON.stringify(HIDE)], opsFile: array })).message).toContain('--ops-file');
    await refused({ ops: [], opsFile: path.join(temp, 'none.json') });
    await refused({ ops: [], opsFile: temp });
    await refused({ ops: [], opsFile: fileOf('shape.json', JSON.stringify({ ops: [HIDE], more: 1 })) });
    await refused({ ops: [], opsFile: fileOf('number.json', '3') });
    await refused({ ops: [], opsFile: fileOf('bytes.json', new Uint8Array([0xff, 0xfe, 0xfd])) });
    const big = await refused({ ops: [], opsFile: fileOf('big.json', ' '.repeat(OPS_BODY_MAX_BYTES + 1)) });
    expect(big.message).toContain('larger than');
  });
});

describe('a file or an id', () => {
  it('reads an argument with the shape of an id as an id, anything else as a file', () => {
    expect(layoutRefOf('default')).toEqual({ kind: 'id', id: 'default' });
    expect(layoutRefOf('./default')).toEqual({ kind: 'file', path: path.resolve('default') });
    expect(layoutRefOf('default.json')).toEqual({ kind: 'file', path: path.resolve('default.json') });
  });

  it('reads plain files only', async () => {
    expect(await readInputText(temp, 10)).toEqual({ kind: 'not_file' });
    expect(await readInputText(path.join(temp, 'none'), 10)).toEqual({ kind: 'absent' });
    expect(await readInputText(fileOf('long.txt', 'x'.repeat(11)), 10)).toEqual({ kind: 'too_large' });
  });
});
