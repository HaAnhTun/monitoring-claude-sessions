// The reads of a running app (ADR 0129): only the two reader GETs, to the loopback address the probe gave, with the control
// token as Bearer, and only an answer of this instance is believed.
import type { httpGetWithHeaders, WorkspaceRef } from '@mcs/engine';
import { describe, expect, it } from 'vitest';

import { connectLayoutServer, type LayoutServerDeps } from './report-client.ts';

const TOKEN = 'a'.repeat(64);
const INSTANCE = '0b9f3f3e-6f0e-4c1e-9a53-0f4f2f1c9d11';
const HASH = `sha256:${'1'.repeat(64)}`;
const WS = { dir: 'ws' } as unknown as WorkspaceRef;

interface Call {
  readonly url: string;
  readonly bearer: string | undefined;
}

function deps(over: { status?: number; instance?: string; body?: unknown; state?: string; url?: string | null } = {}): {
  deps: LayoutServerDeps;
  calls: Call[];
} {
  const calls: Call[] = [];
  const get: typeof httpGetWithHeaders = (url, options) => {
    calls.push({ url, bearer: options.bearer });
    return Promise.resolve({
      ok: true,
      reply: {
        status: over.status ?? 200,
        headers: { 'x-mcs-instance': over.instance ?? INSTANCE },
        body: JSON.stringify(over.body ?? { hash: HASH, clients: [] }),
      },
    });
  };
  return {
    calls,
    deps: {
      probe: () =>
        Promise.resolve({
          state: (over.state ?? 'running') as 'running',
          url: over.url === undefined ? 'http://127.0.0.1:18100' : over.url,
        }),
      httpGet: get,
      token: () => Promise.resolve(TOKEN),
      instanceId: () => Promise.resolve(INSTANCE),
    },
  };
}

describe('the reads of a running app', () => {
  it('sends the token as Bearer to the report and layout routes on loopback only', async () => {
    const scripted = deps();
    const server = await connectLayoutServer(WS, 'runtime', scripted.deps);
    expect(await server?.report()).toEqual({ ok: true, value: { hash: HASH, clients: [] } });
    await server?.report(HASH);
    await server?.layout();
    expect(scripted.calls.map((call) => call.url)).toEqual([
      'http://127.0.0.1:18100/api/v3/layout/report',
      `http://127.0.0.1:18100/api/v3/layout/report?hash=${encodeURIComponent(HASH)}`,
      'http://127.0.0.1:18100/api/v3/layout',
    ]);
    expect(scripted.calls.every((call) => call.bearer === TOKEN)).toBe(true);
  });

  it('is no server when the app does not run, has no address or is not on loopback', async () => {
    for (const over of [{ state: 'stopped' }, { url: null }, { url: 'http://10.0.0.1:80' }]) {
      const scripted = deps(over);
      expect(await connectLayoutServer(WS, 'runtime', scripted.deps), JSON.stringify(over)).toBeNull();
      expect(scripted.calls).toEqual([]);
    }
    const never = deps();
    const none = await connectLayoutServer(WS, 'runtime', { ...never.deps, instanceId: () => Promise.resolve(null) });
    expect(none).toBeNull();
  });

  it('believes no answer of another instance, of another status or of another shape', async () => {
    const answers = [
      { over: { instance: 'another' }, reason: 'bad_answer' },
      { over: { status: 401 }, reason: 'refused' },
      { over: { body: { nonsense: true } }, reason: 'bad_answer' },
    ] as const;
    for (const { over, reason } of answers) {
      const server = await connectLayoutServer(WS, 'runtime', deps(over).deps);
      expect(await server?.report()).toEqual({ ok: false, reason });
    }
  });
});
