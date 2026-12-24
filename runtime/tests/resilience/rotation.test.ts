// A transcript that is replaced under its path (02 5.3, ADR 0015), through the real runtime: another file with another head
// is detected and read from the start. The known limit is pinned too: the identity is the inode and the first 256 bytes, so
// a rewrite in place that keeps both and does not shrink is not seen; `mcs db rebuild` is the repair.
import { closeSync, fstatSync, openSync, readFileSync, renameSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';

import { runCli, waitFor } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import {
  SLUG,
  boot,
  createRig,
  identityResets,
  rollupMismatches,
  rows,
  session,
  transcriptPath,
  turn,
  turns,
  usageTotals,
  writtenTotals,
  type Booted,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000003';
const HEAD_BYTES = 256;

/** Writes `bytes` over the file from its start, without ever shrinking it: the inode stays. */
function rewriteInPlace(file: string, bytes: Buffer): void {
  const inode = statSync(file, { bigint: true }).ino;
  const fd = openSync(file, 'r+');
  try {
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at, bytes.length - at, at);
    expect(fstatSync(fd, { bigint: true }).ino).toBe(inode);
  } finally {
    closeSync(fd);
  }
}

const messageKeys = (run: Booted): string[] =>
  rows<{ k: string }>(run.ctx.db, 'SELECT message_key AS k FROM usage ORDER BY message_key').map((r) => r.k);

describe('a transcript replaced under its path', () => {
  it.each([
    [
      'renamed over it',
      async (staged: string, file: string): Promise<void> => {
        // Windows refuses a rename over a file that is open for this very moment: try again
        await waitFor(
          () => {
            renameSync(staged, file);
            return true;
          },
          { what: 'the rename over the transcript' },
        );
      },
    ],
    [
      // the inode stays, so only the hash of the first 256 bytes can tell
      'written over it in place',
      (staged: string, file: string): Promise<void> => {
        rewriteInPlace(file, readFileSync(staged));
        return Promise.resolve();
      },
    ],
  ])(
    'by a larger file with another head %s is detected, and only the new content counts',
    async (_how, replace) => {
      const rig = await createRig('rotate-replaced');
      const file = transcriptPath(rig, SESSION);
      turn(turn(session(rig, SESSION), 'msg_fixture_old_1'), 'msg_fixture_old_2').write(file);
      const run = await boot(rig);
      expect(usageTotals(run.ctx.db)).toEqual(turns(2));

      const next = session(rig, SESSION, { uuidSeed: 'FIXTURE-rotated' });
      for (const id of ['1', '2', '3']) turn(next, `msg_fixture_new_${id}`);
      const staged = path.join(rig.root, 'staged.jsonl');
      next.write(staged);
      expect(statSync(staged).size).toBeGreaterThan(statSync(file).size);
      expect(readFileSync(staged).subarray(0, HEAD_BYTES)).not.toEqual(readFileSync(file).subarray(0, HEAD_BYTES));
      await replace(staged, file);
      await run.idle();

      expect(identityResets(run.ctx.db)).toEqual(['replaced']);
      expect(usageTotals(run.ctx.db)).toEqual(turns(3));
      expect(messageKeys(run).filter((k) => k.includes('_old_'))).toEqual([]);
      expect(rollupMismatches(run)).toEqual([]);
    },
    120_000,
  );

  it('known limit: the same inode rewritten in place with the same first 256 bytes is not detected; `db rebuild` repairs it', async () => {
    const rig = await createRig('rotate-in-place');
    const file = transcriptPath(rig, SESSION);
    const startMs = Date.now() - 60_000;
    // two files that differ in one three-digit number behind the head, so every later offset is the same
    const version = (firstOutput: number) => {
      const b = session(rig, SESSION, { startMs }).user('FIXTURE prompt one');
      b.assistant({ messageId: 'msg_fixture_a', usage: { input_tokens: 10, output_tokens: firstOutput } });
      return turn(b, 'msg_fixture_b');
    };
    const before = version(111);
    before.write(file);
    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(writtenTotals(before));

    const after = turn(version(999), 'msg_fixture_c');
    const bytes = Buffer.from(`${after.lines().join('\n')}\n`);
    const old = readFileSync(file);
    expect(bytes.subarray(0, HEAD_BYTES)).toEqual(old.subarray(0, HEAD_BYTES));
    expect(bytes.length).toBeGreaterThan(old.length);
    rewriteInPlace(file, bytes);
    await run.idle();

    // the appended turn arrived; the rewritten number did not, and nothing says so
    expect(identityResets(run.ctx.db)).toEqual([]);
    expect(usageTotals(run.ctx.db).output).toBe(writtenTotals(after).output - (999 - 111));
    expect(usageTotals(run.ctx.db).messages).toBe(3);

    await run.stop();
    const rebuilt = await runCli(['db', 'rebuild', '--task', SLUG, '--repo', rig.repo, '--yes', '--confirm', SLUG], {
      mcsHome: rig.mcsHome,
      env: rig.env,
      cwd: rig.root,
    });
    expect(rebuilt.code, rebuilt.stderr).toBe(0);
    const again = await boot(rig);
    expect(usageTotals(again.ctx.db)).toEqual(writtenTotals(after));
    expect(rollupMismatches(again)).toEqual([]);
  }, 180_000);
});
