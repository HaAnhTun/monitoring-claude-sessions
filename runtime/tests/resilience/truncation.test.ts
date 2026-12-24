// A transcript that shrinks (02 5.3, T-TR-07), through the real runtime: the cursor is reset, the records are read again and
// no token is counted twice, whether the cut happens while the runtime runs or while it is stopped, at a line end or inside a
// line.
import { truncateSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  boot,
  count,
  createRig,
  identityResets,
  rollupMismatches,
  session,
  transcriptPath,
  turn,
  turns,
  usageTotals,
  type Booted,
  type Rig,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000002';

interface Written {
  readonly file: string;
  readonly whole: string;
  /** Bytes of the first `n` lines with their line feeds. */
  bytesOf(n: number): number;
}

/** Three turns, six lines. */
function write(rig: Rig): Written {
  const b = session(rig, SESSION);
  for (const id of ['a', 'b', 'c']) turn(b, `msg_fixture_${id}`);
  const lines = b.lines();
  const whole = `${lines.join('\n')}\n`;
  const file = transcriptPath(rig, SESSION);
  writeFileSync(file, whole);
  return { file, whole, bytesOf: (n) => Buffer.byteLength(`${lines.slice(0, n).join('\n')}\n`) };
}

const prompts = (run: Booted): number =>
  count(run.ctx.db, "SELECT count(*) AS n FROM events WHERE entry_kind = 'prompt'");

describe('a transcript that shrinks', () => {
  it('resets the cursor, reads the records again and counts no token twice when it grows back', async () => {
    const rig = await createRig('truncate-live');
    const written = write(rig);
    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(turns(3));

    truncateSync(written.file, written.bytesOf(2));
    await run.idle();
    expect(identityResets(run.ctx.db)).toEqual(['truncated']);
    expect(usageTotals(run.ctx.db)).toEqual(turns(1));
    expect(prompts(run)).toBe(1);
    expect(rollupMismatches(run)).toEqual([]);

    writeFileSync(written.file, written.whole.slice(written.bytesOf(2)), { flag: 'a' });
    await run.idle();
    expect(usageTotals(run.ctx.db)).toEqual(turns(3));
    expect(prompts(run)).toBe(3);
    expect(identityResets(run.ctx.db)).toEqual(['truncated']);
    expect(rollupMismatches(run)).toEqual([]);
  }, 120_000);

  it('cut inside a line while the runtime is stopped is read again at the next start, and the line once completed', async () => {
    const rig = await createRig('truncate-stopped');
    const written = write(rig);
    const first = await boot(rig);
    await first.stop();

    const cut = written.bytesOf(4) + 20;
    truncateSync(written.file, cut);
    const second = await boot(rig);
    expect(identityResets(second.ctx.db)).toEqual(['truncated']);
    expect(usageTotals(second.ctx.db)).toEqual(turns(2));
    expect(count(second.ctx.db, "SELECT partial_bytes AS n FROM transcript_files WHERE kind = 'session'")).toBe(20);
    expect(rollupMismatches(second)).toEqual([]);

    writeFileSync(written.file, Buffer.from(written.whole).subarray(cut), { flag: 'a' });
    await second.idle();
    expect(usageTotals(second.ctx.db)).toEqual(turns(3));
    expect(prompts(second)).toBe(3);
    expect(count(second.ctx.db, 'SELECT sum(invalid_json) AS n FROM transcript_files')).toBe(0);
    expect(rollupMismatches(second)).toEqual([]);
  }, 120_000);
});
