// SEC-22 and SEC-31 (05 sections 5.3 S-LOG and 5.6) on the real logger over the real file system: only allow-listed fields
// with short plain values reach the file, a parse error leaves its name and never its message, and the rotation keeps
// `runtime.log` plus `.1` to `.5` without losing a line while another program holds the file.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { LOG_FIELD_NAMES, LOG_KEEP, createLogger, type Logger } from '@mcs/engine';
import { systemClock } from '@mcs/shared';
import { CANARY, FILE_HOLDER_SKIP_REASON, holdFileOpen, scanFilesFor, useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

const makeTemp = useTempDirs();

/** What every line may carry besides the allow-listed fields. */
const FRAME_NAMES = ['ts', 'level'];

function logFile(purpose: string): { dir: string; file: string } {
  const dir = join(makeTemp(purpose).path, 'logs');
  mkdirSync(dir, { recursive: true });
  return { dir, file: join(dir, 'runtime.log') };
}

function open(file: string, rotateBytes?: number): Logger {
  return createLogger({
    file,
    level: 'debug',
    rotate: true,
    clock: systemClock,
    ...(rotateBytes === undefined ? {} : { rotateBytes }),
  });
}

const linesOf = (file: string): Record<string, unknown>[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** `runtime.log` and every rotated file, oldest first. */
function chain(dir: string): Record<string, unknown>[] {
  const names = [...Array.from({ length: LOG_KEEP }, (_, i) => `runtime.log.${String(LOG_KEEP - i)}`), 'runtime.log'];
  return names.filter((name) => existsSync(join(dir, name))).flatMap((name) => linesOf(join(dir, name)));
}

describe('the logger allow-list (SEC-22)', () => {
  it('drops and counts every field that is not allowed or not plain, and keeps the rest', async () => {
    const { dir, file } = logFile('sec-log-fields');
    const logger = open(file);
    logger.info('request', {
      // allowed names with plain values
      route: '/api/v3/sessions/:sessionId',
      status: 200,
      // names that are not on the list
      prompt: CANARY.prompt,
      query: CANARY.query,
      toolResult: CANARY.toolResult,
      token: CANARY.envToken,
      message: CANARY.thinking,
      // allowed names with values that are not plain
      code: `${CANARY.attachment} with spaces`,
      method: `GET /?q=${CANARY.query}`,
      version: 'x'.repeat(129),
      sessionId: { key: CANARY.key },
      agentId: [CANARY.key],
    });
    await logger.close();

    const [line, ...rest] = linesOf(file);
    expect(rest).toEqual([]);
    expect(Object.keys(line ?? {})).toEqual(['ts', 'level', 'event', 'status', 'route']);
    expect(logger.stats.droppedFields).toBe(10);
    expect(scanFilesFor([dir], Object.values(CANARY))).toEqual([]);
    expect([...LOG_FIELD_NAMES, ...FRAME_NAMES]).toEqual(expect.arrayContaining(Object.keys(line ?? {})));
  });

  it('logs a SyntaxError by its name only, whatever field carries it', async () => {
    const { dir, file } = logFile('sec-log-syntax');
    let failure: unknown;
    try {
      JSON.parse(`{"prompt": ${CANARY.prompt}`);
    } catch (error) {
      failure = error;
    }
    if (!(failure instanceof SyntaxError)) throw new Error('the fixture did not throw a SyntaxError');
    // the trap the rule is about: the message of a parse error quotes its input
    expect(failure.message).toContain(CANARY.prompt.slice(0, 7));

    const logger = open(file);
    logger.error('parse_failed', { code: failure.name, message: failure.message, error: failure, err: failure });
    logger.error('parse_failed', { code: failure.message });
    logger.error('parse_failed', { code: failure, phase: failure.stack });
    logger.error(failure.message);
    await logger.close();

    const lines = linesOf(file);
    expect(lines.map(({ event, code, phase }) => ({ event, code, phase }))).toEqual([
      { event: 'parse_failed', code: 'SyntaxError', phase: undefined },
      { event: 'parse_failed', code: undefined, phase: undefined },
      { event: 'parse_failed', code: undefined, phase: undefined },
      { event: 'invalid_event', code: undefined, phase: undefined },
    ]);
    expect(logger.stats.droppedFields).toBe(7);
    expect(scanFilesFor([dir], [CANARY.prompt, CANARY.prompt.slice(0, 7), 'Unexpected'])).toEqual([]);
  });
});

describe('the rotation of the log (SEC-31)', () => {
  it('keeps runtime.log and .1 to .5 however long it runs, the newest lines in order', async () => {
    const { dir, file } = logFile('sec-log-rotate');
    const logger = open(file, 256);
    const total = 60;
    for (let i = 0; i < total; i += 1) logger.info('tick', { count: i });
    await logger.close();

    expect(readdirSync(dir).sort()).toEqual([
      'runtime.log',
      ...Array.from({ length: LOG_KEEP }, (_, i) => `runtime.log.${String(i + 1)}`),
    ]);
    const counts = chain(dir).map((line) => Number(line['count']));
    expect(counts.at(-1)).toBe(total - 1);
    expect(counts).toEqual(counts.map((_, i) => total - counts.length + i));
    expect(logger.stats).toMatchObject({ rotateFailures: 0, writeFailures: 0 });
    expect(logger.stats.rotations).toBeGreaterThan(LOG_KEEP);
  });

  // the holder is real only where a held file refuses a rename
  const held = FILE_HOLDER_SKIP_REASON === null ? 'held by another program' : `skipped: ${FILE_HOLDER_SKIP_REASON}`;

  it.skipIf(FILE_HOLDER_SKIP_REASON !== null)(
    `loses no line while runtime.log is held past the retry budget (${held})`,
    async () => {
      const { dir, file } = logFile('sec-log-held');
      writeFileSync(file, `${JSON.stringify({ count: -1, fill: 'a'.repeat(1000) })}\n`);
      const holder = await holdFileOpen(file, 60_000);
      if (holder === null) throw new Error('holdFileOpen gave no holder on this platform');
      try {
        const logger = open(file, 512);
        for (let i = 0; i < 5; i += 1) logger.info('tick', { count: i });
        await logger.close();
        expect(logger.stats).toMatchObject({ rotations: 0, rotateFailures: 1, writeFailures: 0 });
        expect(chain(dir).map((line) => line['count'])).toEqual([-1, 0, 1, 2, 3, 4]);
      } finally {
        await holder.stop();
      }
    },
    30_000,
  );
});
