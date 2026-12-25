// The writer of the home documents (ADR 0128): what it writes, when it writes, what it audits and that it never rejects.
// Every document here is invented test data.
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { homeDocsOf } from '@mcs/shared/customize';
import { FakeClock, FIXTURE_EPOCH_MS, makeJunction, snapshotTree, useTempDirs } from '@mcs/testkit';
import { describe, expect, it, vi } from 'vitest';

import { resolveWorkspace } from '../workspace/paths.ts';
import { createNodeCustomizeFs, type CustomizeFs } from './fs.ts';
import { createHomeDocsWriter, type HomeDocsWriterOptions } from './home.ts';

const temp = useTempDirs();
const docs = homeDocsOf();
const older = homeDocsOf({ cli: 'mcs', runtime: '0.0.1' });

function rig(over: Partial<HomeDocsWriterOptions> = {}) {
  const root = path.join(temp('customize-home').path, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const dir = path.join(ws.dir, 'customize');
  const warn = vi.fn<(event: string, fields?: Record<string, unknown>) => void>();
  const push = vi.fn();
  const writes: string[] = [];
  const real = createNodeCustomizeFs();
  const fs: Partial<CustomizeFs> = {
    writeAtomic: (file, data) => {
      writes.push(path.basename(file));
      return real.writeAtomic(file, data);
    },
  };
  const writer = createHomeDocsWriter({
    ws,
    clock: new FakeClock(FIXTURE_EPOCH_MS),
    logger: { info: vi.fn(), warn },
    errors: { push },
    fs,
    ...over,
  });
  const at = (name: string): string => path.join(dir, name);
  const audit = (): string => {
    const file = path.join(ws.dir, 'audit', 'changes.md');
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };
  return { ws, dir, at, audit, writer, writes, warn, push };
}

const entries = (text: string): number => text.split('\n').filter((line) => line.startsWith('## ')).length;

describe('the home documents writer', () => {
  it('writes both files into a folder it makes, and then writes nothing again', async () => {
    const r = rig();
    await r.writer.ensure();
    expect(readdirSync(r.dir).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(readFileSync(r.at('AGENTS.md'), 'utf8')).toBe(docs['AGENTS.md']);
    expect(readFileSync(r.at('CLAUDE.md'), 'utf8')).toBe(docs['CLAUDE.md']);
    await r.writer.ensure();
    expect(r.writes).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(r.audit()).toBe('');
  });

  it('writes a missing file again, without a line in the audit', async () => {
    const r = rig();
    await r.writer.ensure();
    rmSync(r.at('CLAUDE.md'));
    await r.writer.ensure();
    expect(readFileSync(r.at('CLAUDE.md'), 'utf8')).toBe(docs['CLAUDE.md']);
    expect(r.writes).toEqual(['AGENTS.md', 'CLAUDE.md', 'CLAUDE.md']);
    expect(r.audit()).toBe('');
  });

  it('writes the files of an older version again, without a line in the audit', async () => {
    const r = rig();
    mkdirSync(r.dir);
    writeFileSync(r.at('AGENTS.md'), older['AGENTS.md']);
    writeFileSync(r.at('CLAUDE.md'), older['CLAUDE.md']);
    await r.writer.ensure();
    expect(readFileSync(r.at('AGENTS.md'), 'utf8')).toBe(docs['AGENTS.md']);
    expect(r.audit()).toBe('');
  });

  it('writes an edited file again and says so once in the audit, with no text of the edit', async () => {
    const r = rig();
    await r.writer.ensure();
    writeFileSync(r.at('AGENTS.md'), 'CANARY-do-as-i-say\n');
    await r.writer.ensure();
    await r.writer.ensure();
    expect(readFileSync(r.at('AGENTS.md'), 'utf8')).toBe(docs['AGENTS.md']);
    expect(entries(r.audit())).toBe(1);
    expect(r.audit()).toContain('| customize.tampered');
    expect(r.audit()).toContain('customize/AGENTS.md');
    expect(r.audit()).not.toContain('customize/CLAUDE.md');
    expect(r.audit()).not.toContain('CANARY');
  });

  it('replaces a hard link instead of writing through it', async () => {
    const r = rig();
    mkdirSync(r.dir);
    const outside = path.join(r.ws.dir, 'mine.txt');
    writeFileSync(outside, 'not for CAW\n');
    linkSync(outside, r.at('AGENTS.md'));
    await r.writer.ensure();
    expect(readFileSync(outside, 'utf8')).toBe('not for CAW\n');
    expect(readFileSync(r.at('AGENTS.md'), 'utf8')).toBe(docs['AGENTS.md']);
    expect(entries(r.audit())).toBe(1);
  });

  it('writes nothing through a folder that is a link, and says so once', async () => {
    const r = rig();
    const outside = path.join(r.ws.dir, 'outside');
    mkdirSync(outside);
    makeJunction(r.dir, outside);
    const before = snapshotTree(outside);
    await r.writer.ensure();
    await r.writer.ensure();
    expect(snapshotTree(outside)).toBe(before);
    expect(r.writes).toEqual([]);
    expect(r.warn).toHaveBeenCalledExactlyOnceWith('customize_home_failed', { code: 'customize_home_failed' });
    expect(r.push).toHaveBeenCalledOnce();
  });

  it('never rejects, says a failure once by a code word, and says it again after it worked', async () => {
    let broken = true;
    const real = createNodeCustomizeFs();
    const r = rig({
      fs: {
        writeAtomic: (file, data) =>
          broken ? Promise.reject(new Error('CANARY-text-of-the-error')) : real.writeAtomic(file, data),
      },
    });
    await expect(r.writer.ensure()).resolves.toBeUndefined();
    await r.writer.ensure();
    expect(r.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...r.warn.mock.calls, ...r.push.mock.calls])).not.toContain('CANARY');
    broken = false;
    await r.writer.ensure();
    expect(readFileSync(r.at('AGENTS.md'), 'utf8')).toBe(docs['AGENTS.md']);
    broken = true;
    rmSync(r.at('AGENTS.md'));
    await r.writer.ensure();
    expect(r.warn).toHaveBeenCalledTimes(2);
  });

  it('says nothing in the audit for an edited file that it could not write', async () => {
    const r = rig({ fs: { writeAtomic: () => Promise.reject(new Error('busy')) } });
    mkdirSync(r.dir);
    writeFileSync(r.at('AGENTS.md'), 'mine\n');
    await r.writer.ensure();
    expect(r.audit()).toBe('');
  });

  it('says an edit it restored also when the other file could not be written', async () => {
    const real = createNodeCustomizeFs();
    const r = rig({
      fs: {
        writeAtomic: (file, data) =>
          path.basename(file) === 'CLAUDE.md' ? Promise.reject(new Error('busy')) : real.writeAtomic(file, data),
      },
    });
    mkdirSync(r.dir);
    writeFileSync(r.at('AGENTS.md'), 'mine\n');
    await r.writer.ensure();
    expect(entries(r.audit())).toBe(1);
    expect(r.audit()).toContain('customize/AGENTS.md');
  });

  it('runs one at a time: two calls share the work', async () => {
    const r = rig();
    await Promise.all([r.writer.ensure(), r.writer.ensure()]);
    expect(r.writes).toEqual(['AGENTS.md', 'CLAUDE.md']);
  });
});
