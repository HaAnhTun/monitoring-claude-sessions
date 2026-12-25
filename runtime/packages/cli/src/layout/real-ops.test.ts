// The binding of the layout commands to the engine (ADR 0129) over a real folder, with the app stopped: what it reads, how it
// says that the store refused, that a proposal is staged through the store and nothing is applied by it.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { userInstanceDirOf, type OpContext } from '@mcs/engine';
import { CustomizeError } from '@mcs/engine/customize';
import { McsError, systemClock } from '@mcs/shared';
import { DEFAULT_LAYOUT, LAYOUT_MAX_BYTES, makeFinding } from '@mcs/shared/layout';
import { afterAll, describe, expect, it } from 'vitest';

import { REAL_LAYOUT_OPS, cliErrorOfStore } from './real-ops.ts';

const temp = mkdtempSync(path.join(os.tmpdir(), 'mcs-real-ops-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

const silent: OpContext['log'] = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  stats: { droppedFields: 0, rotations: 0, rotateFailures: 0, writeFailures: 0 },
  close: () => Promise.resolve(),
};

let homes = 0;
function contextOf(): { ctx: OpContext; customize: string; home: string } {
  homes += 1;
  const home = path.join(temp, `home-${String(homes)}`);
  mkdirSync(home, { recursive: true });
  const env = { CAW_HOME: home };
  const skillDir = path.resolve('skill');
  const ctx: OpContext = {
    repo: home,
    root: path.join(home, 'instances'),
    skillDir,
    runtimeDir: path.join(skillDir, 'runtime'),
    launcherPath: path.join(skillDir, 'scripts', 'caw.mjs'),
    env,
    clock: systemClock,
    log: silent,
  };
  return { ctx, home, customize: path.join(userInstanceDirOf(env), 'customize') };
}

function layoutFile(customize: string, name: string, text: string): void {
  mkdirSync(path.join(customize, 'layouts'), { recursive: true });
  writeFileSync(path.join(customize, 'layouts', `${name}.json`), text);
}

const work = { ...DEFAULT_LAYOUT, id: 'work' };

describe('reading', () => {
  it('serves the built-in on a fresh home and makes no folder', async () => {
    const { ctx, home } = contextOf();
    const state = await REAL_LAYOUT_OPS.state(ctx);
    expect(state.applied).toMatchObject({ id: 'default', source: 'builtin', by: 'builtin', appliedAt: null });
    expect(state).toMatchObject({ load: { ok: true, code: null }, enabled: false, pending: [], driftOnDisk: false });
    expect(await REAL_LAYOUT_OPS.instance(ctx)).toEqual({
      initialized: false,
      running: false,
      url: null,
      viewers: null,
      boundSlots: null,
    });
    expect(existsSync(path.join(home, 'instances'))).toBe(false);
  });

  it('reads a file, the built-in without one, and says nothing for another id', async () => {
    const { ctx, customize } = contextOf();
    expect(await REAL_LAYOUT_OPS.read(ctx, 'default')).toMatchObject({ kind: 'ok', origin: 'builtin' });
    layoutFile(customize, 'work', JSON.stringify(work));
    expect(await REAL_LAYOUT_OPS.read(ctx, 'work')).toMatchObject({ kind: 'ok', origin: 'file' });
    expect(await REAL_LAYOUT_OPS.read(ctx, 'other')).toEqual({ kind: 'absent' });
    expect(await REAL_LAYOUT_OPS.read(ctx, '../work')).toEqual({ kind: 'absent' });
  });

  it('gives a finding for a file it cannot use', async () => {
    const { ctx, customize } = contextOf();
    const codes = async (name: string): Promise<string[]> => {
      const found = await REAL_LAYOUT_OPS.read(ctx, name);
      return found.kind === 'invalid' ? found.findings.map((finding) => finding.code) : [found.kind];
    };
    layoutFile(customize, 'big', ' '.repeat(LAYOUT_MAX_BYTES + 1));
    layoutFile(customize, 'other-id', JSON.stringify(work));
    layoutFile(customize, 'text', '{');
    mkdirSync(path.join(customize, 'layouts', 'folder.json'), { recursive: true });
    expect(await codes('big')).toEqual(['layout_too_large']);
    expect(await codes('other-id')).toEqual(['id_mismatch']);
    expect(await codes('text')).toEqual(['layout_syntax']);
    expect(await codes('folder')).toEqual(['layout_schema']);
  });

  it('reads nothing through a linked folder', async () => {
    const { ctx, customize } = contextOf();
    const elsewhere = path.join(temp, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, 'work.json'), JSON.stringify(work));
    mkdirSync(customize, { recursive: true });
    symlinkSync(elsewhere, path.join(customize, 'layouts'), 'junction');
    expect(await REAL_LAYOUT_OPS.read(ctx, 'work')).toMatchObject({ kind: 'invalid' });
  });
});

describe('staging', () => {
  it('stages a proposal through the store, applies nothing and makes the app folder', async () => {
    const { ctx, customize } = contextOf();
    const result = await REAL_LAYOUT_OPS.propose(ctx, {
      source: 'agent',
      ops: [{ op: 'set', panel: 'terminal', title: 'Mine' }],
      request: 'name the terminal',
    });
    expect(result).toMatchObject({ unchanged: false, existing: false, proposal: { status: 'pending' } });
    expect(existsSync(path.join(userInstanceDirOf(ctx.env), 'instance.json'))).toBe(true);
    expect(existsSync(path.join(customize, 'active.json'))).toBe(false);
    const state = await REAL_LAYOUT_OPS.state(ctx);
    expect(state.pending.map((proposal) => proposal.id)).toEqual([result.proposal?.id]);
    expect(state.applied.source).toBe('builtin');
  });

  it('says what the store refused with a CLI code', async () => {
    const { ctx } = contextOf();
    await expect(
      REAL_LAYOUT_OPS.propose(ctx, { source: 'agent', ops: [{ op: 'hide', panel: 'nobody' }] }),
    ).rejects.toMatchObject({ code: 'LAYOUT_INVALID', details: { reason: 'layout_invalid' } });
  });

  it('maps every refusal to a code and passes other errors on', () => {
    const codeOf = (error: unknown): string | undefined => (error instanceof McsError ? error.code : undefined);
    expect(codeOf(cliErrorOfStore(new CustomizeError('proposal_not_found')))).toBe('PROPOSAL_NOT_FOUND');
    expect(codeOf(cliErrorOfStore(new CustomizeError('proposal_stale')))).toBe('PROPOSAL_STALE');
    expect(codeOf(cliErrorOfStore(new CustomizeError('layout_not_found')))).toBe('LAYOUT_NOT_FOUND');
    expect(codeOf(cliErrorOfStore(new CustomizeError('layout_busy')))).toBe('WORKSPACE_BUSY');
    const many = Array.from({ length: 5 }, () => makeFinding('layout_schema', ''));
    const refused = cliErrorOfStore(new CustomizeError('layout_invalid', many));
    expect(refused).toBeInstanceOf(McsError);
    expect((refused as McsError).details?.['findings']).toHaveLength(3);
    const other = new Error('other');
    expect(cliErrorOfStore(other)).toBe(other);
  });
});
