import { createHash, createHmac } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ControlAuditLineSchema, type ControlAuditLine } from '@mcs/shared';
import { CANARY, FIXTURE_EPOCH_MS, FakeClock, scanFilesFor, useTempDirs } from '@mcs/testkit';

import {
  AUDIT_KEPT_FILES,
  AUDIT_MAX_BYTES,
  brokenChainLines,
  checkAuditChain,
  createControlAudit,
  type AuditOptions,
} from './audit.ts';

// FIXTURE: invented data for tests
const GRANT = { id: 'g_000000000001', label: 'nightly run' };
const temp = useTempDirs();

function setup(o: Partial<AuditOptions> = {}) {
  const dir = o.dir ?? temp('control-audit').path;
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const audit = createControlAudit({ clock, ...o, dir });
  let failures = 0;
  audit.onFailure(() => (failures += 1));
  return { dir, clock, audit, failures: () => failures };
}

const file = (dir: string, name = 'control.jsonl'): string => path.join(dir, 'audit', name);

async function rawLines(target: string): Promise<string[]> {
  return (await readFile(target, 'utf8')).split('\n').filter((line) => line !== '');
}

async function lines(dir: string, name?: string): Promise<ControlAuditLine[]> {
  return (await rawLines(file(dir, name))).map((line) => ControlAuditLineSchema.parse(JSON.parse(line)));
}

const short = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);

describe('TC-CTL-33 the audit of agent control', () => {
  it('writes every mutating call as its own line of metadata', async () => {
    const { dir, clock, audit } = setup();
    for (const verb of ['prompt', 'prompt', 'spawn', 'kill', 'interrupt', 'note'] as const) {
      await audit.record({ verb, outcome: 'ok', grant: GRANT, session: 'shop-1' });
    }
    await audit.record({ verb: 'mode', outcome: 'on' });
    const written = await lines(dir);
    expect(written.map((line) => line.verb)).toEqual([
      'prompt',
      'prompt',
      'spawn',
      'kill',
      'interrupt',
      'note',
      'mode',
    ]);
    expect(written.map((line) => line.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(written[0]).toEqual({
      v: 1,
      seq: 1,
      t: new Date(clock.now()).toISOString(),
      grant: GRANT.id,
      label: GRANT.label,
      subject: null,
      verb: 'prompt',
      session: 'shop-1',
      outcome: 'ok',
      bytes: null,
      fp: null,
      count: 1,
      prev: null,
    });
  });

  it('counts read-only calls into one line per grant, verb and minute', async () => {
    const { dir, clock, audit } = setup();
    const other = { id: 'g_000000000002', label: 'other' };
    for (let index = 0; index < 50; index += 1) {
      await audit.record({ verb: 'wait', outcome: 'ok', grant: GRANT, session: 'shop-1' });
    }
    await audit.record({ verb: 'ls', outcome: 'ok', grant: GRANT });
    await audit.record({ verb: 'wait', outcome: 'ok', grant: other, session: 'shop-1' });
    await audit.record({ verb: 'result', outcome: 'ok', grant: GRANT, session: 'shop-1' });
    await audit.record({ verb: 'result', outcome: 'ok', grant: GRANT, session: 'shop-2' });
    await audit.record({ verb: 'result', outcome: 'terminal_not_found', grant: GRANT, session: 'x-1' });
    clock.advance(59_999);
    await audit.sweep();
    await expect(readFile(file(dir), 'utf8')).rejects.toThrow();
    clock.advance(1);
    await audit.sweep();
    expect((await lines(dir)).map((line) => [line.grant, line.verb, line.outcome, line.session, line.count])).toEqual([
      [GRANT.id, 'wait', 'ok', 'shop-1', 50],
      [GRANT.id, 'ls', 'ok', null, 1],
      [other.id, 'wait', 'ok', 'shop-1', 1],
      [GRANT.id, 'result', 'ok', null, 2],
      [GRANT.id, 'result', 'terminal_not_found', 'x-1', 1],
    ]);
    // The next minute starts a new line.
    await audit.record({ verb: 'wait', outcome: 'ok', grant: GRANT, session: 'shop-1' });
    await audit.flush();
    expect((await lines(dir)).at(-1)).toMatchObject({ verb: 'wait', count: 1 });
  });

  it('counts refused calls like reads, so that a loop of refusals leaves the history in place', async () => {
    const { dir, audit } = setup({ maxBytes: 600 });
    await audit.record({ verb: 'mode', outcome: 'on' });
    for (let index = 0; index < 200; index += 1) {
      const refused = { verb: 'kill', outcome: 'terminal_not_found', refused: true } as const;
      await audit.record({ ...refused, grant: GRANT, session: 'x-1' });
    }
    await audit.flush();
    expect((await lines(dir)).map((line) => [line.verb, line.outcome, line.session, line.count])).toEqual([
      ['mode', 'on', null, 1],
      ['kill', 'terminal_not_found', 'x-1', 200],
    ]);
  });

  it('drops from a counted refusal what its calls do not share, and keeps a call that was not refused apart', async () => {
    const { dir, audit } = setup();
    const busy = { verb: 'prompt', outcome: 'session_busy', grant: GRANT, session: 'shop-1' } as const;
    await audit.record({ ...busy, refused: true, bytes: 10, fp: 'aaaaaaaaaaaa' });
    await audit.record({ ...busy, refused: true, bytes: 12, fp: 'bbbbbbbbbbbb' });
    await audit.record({ ...busy, bytes: 14, fp: 'cccccccccccc' });
    await audit.flush();
    expect((await lines(dir)).map((line) => [line.session, line.bytes, line.fp, line.count])).toEqual([
      ['shop-1', 14, 'cccccccccccc', 1],
      ['shop-1', null, null, 2],
    ]);
  });

  it('writes the counted lines of a past minute before the next line, and failed bearers once a minute', async () => {
    const { dir, clock, audit } = setup();
    for (let index = 0; index < 30; index += 1) await audit.record({ verb: 'auth', outcome: 'grant_required' });
    clock.advance(60_000);
    await audit.record({ verb: 'kill', outcome: 'ok', grant: GRANT, session: 'shop-1' });
    expect((await lines(dir)).map((line) => [line.verb, line.count, line.grant])).toEqual([
      ['auth', 30, null],
      ['kill', 1, GRANT.id],
    ]);
  });

  it('puts no value into a line that is not of the shape of its field', async () => {
    const { dir, audit, failures } = setup();
    await audit.record({
      verb: 'prompt',
      outcome: `refused ${CANARY.prompt}`,
      grant: { id: CANARY.prompt, label: `${CANARY.prompt}/../x` },
      session: `${CANARY.prompt} /home/x`,
      subject: '../up',
      bytes: -1,
      fp: CANARY.prompt,
    });
    expect((await lines(dir))[0]).toMatchObject({
      grant: null,
      label: null,
      session: null,
      subject: null,
      outcome: 'invalid',
      bytes: null,
      fp: null,
    });
    expect(failures()).toBe(0);
    expect(scanFilesFor([dir], [CANARY.prompt])).toEqual([]);
  });

  it('asks for a file that only its owner reads', async () => {
    const modes: number[] = [];
    const { audit } = setup({
      appendFile: (target, data, options) => {
        modes.push(options.mode);
        return appendFile(target, data, options);
      },
    });
    await audit.record({ verb: 'mode', outcome: 'on' });
    expect(modes).toEqual([0o600]);
  });

  it('answers the newest lines, also after a restart', async () => {
    const { dir, audit } = setup();
    for (let index = 0; index < 205; index += 1) await audit.record({ verb: 'kill', outcome: 'ok', grant: GRANT });
    const tail = await audit.tail(3);
    expect(tail.total).toBe(205);
    expect(tail.lines.map((line) => line.seq)).toEqual([203, 204, 205]);
    expect((await audit.tail(500)).lines).toHaveLength(200);
    const restarted = setup({ dir }).audit;
    expect((await restarted.tail(2)).lines.map((line) => line.seq)).toEqual([204, 205]);
    await restarted.record({ verb: 'kill', outcome: 'ok', grant: GRANT });
    expect((await restarted.tail(2)).lines.map((line) => line.seq)).toEqual([205, 206]);
    expect((await setup().audit.tail(5)).lines).toEqual([]);
  });
});

describe('TC-CTL-34 the chain of the audit', () => {
  it('links every line to the one before, so that a removed middle line shows', async () => {
    const { dir, audit } = setup();
    for (const outcome of ['on', 'off', 'on']) await audit.record({ verb: 'mode', outcome });
    const raw = await rawLines(file(dir));
    expect((await lines(dir)).map((line) => line.prev)).toEqual([null, short(raw[0]!), short(raw[1]!)]);
    expect(brokenChainLines(raw)).toEqual([]);
    expect(brokenChainLines([raw[0]!, raw[2]!])).toEqual([1]);
    expect(brokenChainLines([raw[0]!, raw[1]!.replace('"off"', '"on"'), raw[2]!])).toEqual([2]);
    expect(brokenChainLines([raw[0]!, 'not json', raw[2]!])).toEqual([1, 2]);
  });

  it('continues the chain and the count after a restart, also after a half written line', async () => {
    const { dir, audit } = setup();
    await audit.record({ verb: 'mode', outcome: 'on' });
    await audit.record({ verb: 'mode', outcome: 'off' });
    await appendFile(file(dir), '{"v":1,"seq":3');
    const restarted = setup({ dir }).audit;
    await restarted.record({ verb: 'mode', outcome: 'on' });
    const raw = await rawLines(file(dir));
    expect(raw).toHaveLength(4);
    const last = ControlAuditLineSchema.parse(JSON.parse(raw[3]!));
    expect(last).toMatchObject({ seq: 3, prev: short(raw[2]!) });
    expect(brokenChainLines(raw)).toEqual([2]);
  });
});

describe('TC-CTL-35 rotation of the audit', () => {
  it('rotates at 1 MiB, keeps 6 older files and keeps the chain across them', async () => {
    expect([AUDIT_MAX_BYTES, AUDIT_KEPT_FILES]).toEqual([1024 * 1024, 6]);
    const { dir, audit } = setup({ maxBytes: 600 });
    for (let index = 0; index < 40; index += 1) await audit.record({ verb: 'kill', outcome: 'ok', grant: GRANT });
    const names = (await readdir(path.join(dir, 'audit'))).sort();
    expect(names).toEqual([
      'control.1.jsonl',
      'control.2.jsonl',
      'control.3.jsonl',
      'control.4.jsonl',
      'control.5.jsonl',
      'control.6.jsonl',
      'control.jsonl',
    ]);
    const all: string[] = [];
    for (const name of [...names.slice(0, 6).reverse(), 'control.jsonl']) {
      const text = await readFile(file(dir, name), 'utf8');
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(600);
      all.push(...text.split('\n').filter((line) => line !== ''));
    }
    // The first line of what is left points at a line that was deleted with the oldest file.
    expect(brokenChainLines(all)).toEqual([]);
    expect(JSON.parse(all.at(-1)!)).toMatchObject({ seq: 40 });
  });

  it('shifts the older files only up to the first free number, so that a repeated rotation eats no history', async () => {
    const { dir, audit } = setup({ maxBytes: 300 });
    await mkdir(path.join(dir, 'audit'));
    // As a rotation that failed at its last step leaves it: number 1 is free.
    for (const index of [2, 3, 4, 5, 6])
      await writeFile(file(dir, `control.${String(index)}.jsonl`), `${String(index)}\n`);
    await audit.record({ verb: 'kill', outcome: 'ok', grant: GRANT });
    await audit.record({ verb: 'kill', outcome: 'ok', grant: GRANT });
    for (const index of [2, 3, 4, 5, 6]) {
      expect(await readFile(file(dir, `control.${String(index)}.jsonl`), 'utf8')).toBe(`${String(index)}\n`);
    }
    expect((await lines(dir, 'control.1.jsonl')).map((line) => line.seq)).toEqual([1]);
    expect((await lines(dir)).map((line) => line.seq)).toEqual([2]);
  });

  it('continues from the newest older file when a restart finds no live file', async () => {
    const dir = temp('control-audit').path;
    const first = setup({ dir }).audit;
    await first.record({ verb: 'mode', outcome: 'on' });
    const kept = await readFile(file(dir), 'utf8');
    await writeFile(file(dir, 'control.1.jsonl'), kept);
    await rm(file(dir));
    await setup({ dir }).audit.record({ verb: 'mode', outcome: 'off' });
    expect((await lines(dir))[0]).toMatchObject({ seq: 2, prev: short(kept.trimEnd()) });
  });
});

describe('TC-AUDSEC-46 the chain over the files that are kept (AUDSEC-F17)', () => {
  /** A log of 14 lines in a live file and older ones. */
  async function rotated(): Promise<string> {
    const { dir, audit } = setup({ maxBytes: 900 });
    for (let index = 0; index < 14; index += 1) await audit.record({ verb: 'kill', outcome: 'ok', grant: GRANT });
    expect((await readdir(path.join(dir, 'audit'))).length).toBeGreaterThan(2);
    return dir;
  }
  const rewrite = async (target: string, change: (lines: string[]) => string[]): Promise<void> =>
    writeFile(target, `${change(await rawLines(target)).join('\n')}\n`);

  it('holds over a log that was rotated', async () => {
    const dir = await rotated();
    expect(await checkAuditChain(dir)).toEqual({ checked: 14, broken: 0, first: null });
  });

  it('names the file and the line that do not follow the line before, also where two files join', async () => {
    const dir = await rotated();
    const older = await rawLines(file(dir, 'control.1.jsonl'));
    expect(older.length).toBeGreaterThan(1);
    await rewrite(file(dir, 'control.1.jsonl'), (lines) => lines.slice(0, -1));
    expect(await checkAuditChain(dir)).toEqual({ checked: 13, broken: 1, first: { file: 'control.jsonl', line: 1 } });

    await rewrite(file(dir, 'control.1.jsonl'), () => [older[0]!.replace('"ok"', '"no"'), ...older.slice(1)]);
    expect(await checkAuditChain(dir)).toEqual({
      checked: 14,
      broken: 1,
      first: { file: 'control.1.jsonl', line: 2 },
    });
  });

  it('leaves a line that is still being written aside, and reports it once it was closed', async () => {
    const { dir, audit } = setup();
    await audit.record({ verb: 'mode', outcome: 'on' });
    await appendFile(file(dir), '{"v":1,"seq":2');
    expect(await checkAuditChain(dir)).toEqual({ checked: 1, broken: 0, first: null });
    await setup({ dir }).audit.record({ verb: 'mode', outcome: 'off' });
    expect(await checkAuditChain(dir)).toEqual({ checked: 3, broken: 1, first: { file: 'control.jsonl', line: 2 } });
  });

  it('reports an unreadable first line, which no line before it can show', async () => {
    const { dir, audit } = setup();
    await audit.record({ verb: 'mode', outcome: 'on' });
    await writeFile(file(dir), 'not a line\n');
    expect(await checkAuditChain(dir)).toEqual({ checked: 1, broken: 1, first: { file: 'control.jsonl', line: 1 } });
  });

  it('reads again after a break, as a rotation can move the files between two reads', async () => {
    const dir = await rotated();
    let missed = false;
    const answer = await checkAuditChain(dir, (target) => {
      // the first read finds one older file already gone to its next number
      if (!missed && target === file(dir, 'control.1.jsonl')) {
        missed = true;
        return Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }));
      }
      return readFile(target, 'utf8');
    });
    expect([missed, answer]).toEqual([true, { checked: 14, broken: 0, first: null }]);
  });

  it('is empty without a log, and says nothing about a log that it cannot read', async () => {
    expect(await checkAuditChain(temp('control-audit').path)).toEqual({ checked: 0, broken: 0, first: null });
    const elsewhere = await rotated();
    const dir = temp('control-audit').path;
    await symlink(path.join(elsewhere, 'audit'), path.join(dir, 'audit'), 'junction');
    expect(await checkAuditChain(dir)).toBeNull();
  });
});

describe('TC-CTL-36 an audit that cannot be written', () => {
  it('tries once more, then reports the failure and says it is not healthy', async () => {
    let calls = 0;
    let broken = false;
    const { dir, audit, failures } = setup({
      appendFile: (target, data, options) => {
        calls += 1;
        return broken ? Promise.reject(new Error('no space')) : appendFile(target, data, options);
      },
    });
    expect(audit.healthy()).toBe(true);
    await audit.record({ verb: 'mode', outcome: 'on' });
    broken = true;
    await expect(audit.record({ verb: 'kill', outcome: 'ok', grant: GRANT })).resolves.toBe(false);
    expect([calls, failures(), audit.healthy()]).toEqual([3, 1, false]);
    broken = false;
    await expect(audit.record({ verb: 'resume', outcome: 'ok' })).resolves.toBe(true);
    expect(audit.healthy()).toBe(true);
    const written = await rawLines(file(dir));
    expect(written).toHaveLength(2);
    expect(brokenChainLines(written)).toEqual([]);
  });

  it('succeeds when only the first try fails', async () => {
    let calls = 0;
    const { audit, failures } = setup({
      appendFile: (target, data, options) => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('once')) : appendFile(target, data, options);
      },
    });
    await expect(audit.record({ verb: 'mode', outcome: 'on' })).resolves.toBe(true);
    expect(failures()).toBe(0);
  });

  it('reports a counted line that cannot be written', async () => {
    const { clock, audit, failures } = setup({ appendFile: () => Promise.reject(new Error('no space')) });
    await audit.record({ verb: 'ls', outcome: 'ok', grant: GRANT });
    clock.advance(60_000);
    await audit.sweep();
    expect(failures()).toBe(1);
  });

  it('never writes through a link', async () => {
    const dir = temp('control-audit').path;
    const elsewhere = temp('control-elsewhere').path;
    await mkdir(path.join(elsewhere, 'audit'));
    await symlink(path.join(elsewhere, 'audit'), path.join(dir, 'audit'), 'junction');
    const { audit, failures } = setup({ dir });
    await expect(audit.record({ verb: 'mode', outcome: 'on' })).resolves.toBe(false);
    expect(failures()).toBe(1);
    expect(await readdir(path.join(elsewhere, 'audit'))).toEqual([]);
    expect((await audit.tail(5)).lines).toEqual([]);
  });
});

describe('TC-CTL-37 the fingerprint of a prompt and the sign-in links', () => {
  it('is a keyed hash with a key of this run only', () => {
    const salt = Buffer.alloc(32, 7);
    const first = setup({ random: () => salt }).audit;
    const same = setup().audit;
    const other = setup().audit;
    const expected = createHmac('sha256', salt).update('line one\nline two').digest('hex').slice(0, 12);
    expect(first.fingerprint('line one\r\nline two  ')).toBe(expected);
    expect(same.fingerprint('yes')).toBe(same.fingerprint('yes'));
    expect(same.fingerprint('yes')).toMatch(/^[0-9a-f]{12}$/);
    expect(other.fingerprint('yes')).not.toBe(same.fingerprint('yes'));
    expect(same.fingerprint('yes')).not.toBe(short('yes'));
  });

  it('writes a line for every sign-in link, whatever the mode, and counts them', async () => {
    const { dir, clock, audit } = setup();
    expect(audit.accessCodes()).toEqual({ lastAt: null, count: 0 });
    await audit.accessCodeMinted();
    clock.advance(1000);
    await audit.accessCodeMinted();
    expect(audit.accessCodes()).toEqual({ lastAt: clock.now(), count: 2 });
    expect((await lines(dir)).map((line) => [line.verb, line.outcome, line.grant])).toEqual([
      ['access_code', 'ok', null],
      ['access_code', 'ok', null],
    ]);
  });
});
