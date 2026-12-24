// The hardened file access of the customization store (ADR 0121): a read opens first and checks what it opened, so a hard
// link, a junction or a file swapped between the look and the open is never parsed.
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { makeJunction, useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { createNodeCustomizeFs } from './fs.ts';

const temp = useTempDirs();

function folder(): string {
  return temp('customize-fs').path;
}

describe('LAY-L2a: the hardened read', () => {
  it('returns the bytes of a regular file, and says absent and too large', async () => {
    const dir = folder();
    const file = path.join(dir, 'a.json');
    writeFileSync(file, '{"a":1}');
    const fs = createNodeCustomizeFs();
    await expect(fs.read(file, 100)).resolves.toEqual({ kind: 'ok', bytes: Buffer.from('{"a":1}') });
    await expect(fs.read(path.join(dir, 'b.json'), 100)).resolves.toEqual({ kind: 'absent' });
    await expect(fs.read(path.join(file, 'below'), 100)).resolves.toEqual({ kind: 'absent' });
    await expect(fs.read(file, 6)).resolves.toEqual({ kind: 'too_large' });
    await expect(fs.read(file, 7)).resolves.toMatchObject({ kind: 'ok' });
  });

  it('says unreadable for a folder in the place of a file', async () => {
    const dir = folder();
    mkdirSync(path.join(dir, 'a.json'));
    await expect(createNodeCustomizeFs().read(path.join(dir, 'a.json'), 100)).resolves.toEqual({
      kind: 'unreadable',
    });
  });

  it('refuses a hard link: the file has another name somewhere', async () => {
    const dir = folder();
    writeFileSync(path.join(dir, 'other.txt'), 'not yours');
    linkSync(path.join(dir, 'other.txt'), path.join(dir, 'a.json'));
    await expect(createNodeCustomizeFs().read(path.join(dir, 'a.json'), 100)).resolves.toEqual({ kind: 'link' });
  });

  it('refuses a junction in the place of a file', async () => {
    const dir = folder();
    mkdirSync(path.join(dir, 'target'));
    makeJunction(path.join(dir, 'a.json'), path.join(dir, 'target'));
    await expect(createNodeCustomizeFs().read(path.join(dir, 'a.json'), 100)).resolves.toEqual({ kind: 'link' });
  });

  it('refuses a file that was swapped between the look and the open (device and inode differ)', async () => {
    const dir = folder();
    const file = path.join(dir, 'a.json');
    writeFileSync(file, 'first');
    writeFileSync(path.join(dir, 'second'), 'second');
    const fs = createNodeCustomizeFs({
      beforeOpen: () => {
        renameSync(path.join(dir, 'second'), file);
      },
    });
    await expect(fs.read(file, 100)).resolves.toEqual({ kind: 'changed' });
  });

  it('refuses a file that was swapped for a hard link between the look and the open', async () => {
    const dir = folder();
    const file = path.join(dir, 'a.json');
    writeFileSync(file, 'first');
    writeFileSync(path.join(dir, 'secret'), 'secret');
    const fs = createNodeCustomizeFs({
      beforeOpen: () => {
        rmSync(file);
        linkSync(path.join(dir, 'secret'), file);
      },
    });
    await expect(fs.read(file, 100)).resolves.toEqual({ kind: 'link' });
  });
});

describe('LAY-L2a: folders, lists and the exclusive copy', () => {
  it('reports a junction folder as a link and an absent folder as absent', async () => {
    const dir = folder();
    mkdirSync(path.join(dir, 'target'));
    makeJunction(path.join(dir, 'linked'), path.join(dir, 'target'));
    writeFileSync(path.join(dir, 'plain'), '');
    const fs = createNodeCustomizeFs();
    await expect(fs.dirState(path.join(dir, 'target'))).resolves.toBe('ok');
    await expect(fs.dirState(path.join(dir, 'missing'))).resolves.toBe('absent');
    await expect(fs.dirState(path.join(dir, 'linked'))).resolves.toBe('link');
    await expect(fs.dirState(path.join(dir, 'plain'))).resolves.toBe('link');
    await expect(fs.list(path.join(dir, 'missing'))).resolves.toEqual([]);
  });

  it('keeps the first copy and never writes over it', async () => {
    const dir = folder();
    const copy = path.join(dir, 'a.json.bad');
    const fs = createNodeCustomizeFs();
    await fs.keepCopy(copy, Buffer.from('one'));
    await fs.keepCopy(copy, Buffer.from('two'));
    expect(readFileSync(copy, 'utf8')).toBe('one');
  });

  it('writes atomically into a folder it creates, moves and removes', async () => {
    const dir = folder();
    const fs = createNodeCustomizeFs();
    const file = path.join(dir, 'x', 'a.json');
    await fs.writeAtomic(file, 'text');
    expect(await fs.list(path.join(dir, 'x'))).toEqual(['a.json']);
    await fs.move(file, path.join(dir, 'y', 'b.json'));
    expect(readFileSync(path.join(dir, 'y', 'b.json'), 'utf8')).toBe('text');
    await fs.remove(path.join(dir, 'y', 'b.json'));
    await fs.remove(path.join(dir, 'y', 'b.json'));
    expect(await fs.list(path.join(dir, 'y'))).toEqual([]);
  });
});
