// The restore routes on a real instance (ADR 0113): the app, the database, the access service and the terminal side as the boot
// code builds them, over the REAL user services of the engine with a scripted pseudo terminal. A restore file of a last run and the
// monitored session it names are written before the services start, so the list is the engine's own. The security matrix of the
// two routes, the forget, and that nothing of a transcript is ever in an answer or a log line.
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { ErrorEnvelopeSchema, routes, type ErrorCode } from '@mcs/shared';
import { CANARY, httpRequest } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CONTROL_TOKEN,
  ENTRY_ID,
  SESSION_ID,
  closeRestoreStacks,
  startRestoreStack,
  type HttpReply,
  type RestoreStack,
} from './helpers/restore-stack.ts';

afterEach(closeRestoreStacks);

const get = (s: RestoreStack, headers?: Record<string, string>): Promise<HttpReply> => s.get(headers);
const post = (s: RestoreStack, body: unknown, o?: Parameters<RestoreStack['post']>[1]): Promise<HttpReply> =>
  s.post(body, o);

function codeOf(reply: HttpReply): ErrorCode | undefined {
  const parsed = ErrorEnvelopeSchema.safeParse(JSON.parse(reply.body));
  return parsed.success ? parsed.data.error.code : undefined;
}

async function listOf(s: RestoreStack) {
  const reply = await get(s);
  expect(reply.status, reply.body).toBe(200);
  return routes.terminalRestorable.response.parse(JSON.parse(reply.body));
}

describe('the restore routes of a real instance', () => {
  it('lists what the last run had open, forgets it once or twice, and never answers or logs a prompt', async () => {
    const s = await startRestoreStack();
    const seen: string[] = [];
    const first = await get(s);
    seen.push(first.body);
    expect(first.headers['cache-control']).toBe('no-store');
    const listed = await listOf(s);
    expect(listed).toMatchObject({
      available: true,
      policy: 'ask',
      lastRun: { reason: 'unclean', terminals: 1, forced: false },
      spacingMs: 400,
      maxSessions: 8,
    });
    expect(listed.entries).toMatchObject([
      { id: ENTRY_ID, sessionId: SESSION_ID, path: s.folder, name: 'work', status: 'restorable', origin: 'previous' },
    ]);

    for (const forgotten of [1, 0]) {
      const reply = await post(s, { ids: [ENTRY_ID] });
      seen.push(reply.body);
      expect([reply.status, JSON.parse(reply.body)]).toEqual([200, { forgotten }]);
    }
    const after = await get(s);
    seen.push(after.body);
    expect((await listOf(s)).entries).toEqual([]);

    for (const body of seen) expect(body).not.toContain(CANARY.prompt);
    const log = readFileSync(s.logFile, 'utf8');
    for (const secret of [CANARY.prompt, SESSION_ID, ENTRY_ID, path.basename(path.dirname(s.folder))]) {
      expect(log.includes(secret), 'a private value is in the log').toBe(false);
    }
  });

  it('takes the session cookie only, the page origin and the same site; a refused forget changes nothing', async () => {
    const s = await startRestoreStack();
    // the token is a real one: a reader route takes it, so the refusals below are about these two routes
    const reader = await httpRequest(s.port, routes.listToolCalls.path, {
      headers: { Authorization: `Bearer ${CONTROL_TOKEN}` },
    });
    expect(reader.status).toBe(200);
    const body = { ids: [ENTRY_ID] };
    for (const headers of [{}, { Authorization: `Bearer ${CONTROL_TOKEN}` }] as Record<string, string>[]) {
      expect([(await get(s, headers)).status, codeOf(await get(s, headers))]).toEqual([401, 'access_required']);
      const refused = await post(s, body, { headers });
      expect([refused.status, codeOf(refused)]).toEqual([401, 'access_required']);
    }
    const foreign = await post(s, body, { origin: 'http://evil.example' });
    expect([foreign.status, codeOf(foreign)]).toEqual([403, 'origin_not_allowed']);
    const crossSite = await post(s, body, { headers: { Cookie: s.cookie, 'Sec-Fetch-Site': 'cross-site' } });
    expect([crossSite.status, codeOf(crossSite)]).toEqual([403, 'cross_site_request']);
    const crossSiteRead = await get(s, { Cookie: s.cookie, 'Sec-Fetch-Site': 'cross-site' });
    expect([crossSiteRead.status, codeOf(crossSiteRead)]).toEqual([403, 'cross_site_request']);
    expect((await listOf(s)).entries).toHaveLength(1);
  });

  it('refuses an extra key, a bad id, 65 ids and a body over 4 KiB, and changes nothing', async () => {
    const s = await startRestoreStack();
    const many = Array.from({ length: 65 }, (_, i) => `r_${i.toString(16).padStart(12, '0')}`);
    const cases: [string, unknown, number, ErrorCode][] = [
      ['an extra key', { ids: [ENTRY_ID], path: s.folder }, 400, 'validation_failed'],
      ['a bad id', { ids: [ENTRY_ID, '../x'] }, 400, 'validation_failed'],
      ['65 ids', { ids: many }, 400, 'validation_failed'],
      ['over 4 KiB', { ids: [ENTRY_ID], pad: 'x'.repeat(4097) }, 413, 'payload_too_large'],
    ];
    for (const [label, body, status, code] of cases) {
      const reply = await post(s, body);
      expect([reply.status, codeOf(reply)], label).toEqual([status, code]);
    }
    expect((await listOf(s)).entries).toHaveLength(1);
  });
});
