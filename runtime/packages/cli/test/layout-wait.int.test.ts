// The person and the browser against a running app (ADR 0129): `wait` returns what the person did through the session routes,
// `verify` judges posted render reports, the command line asks for nothing but reader GETs, no terminal is touched and no
// secret is printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { cliEnvelopeSchema } from '@mcs/shared';
import { LayoutStageDataSchema, LayoutVerifyDataSchema, LayoutWaitDataSchema } from '@mcs/shared/customize';
import { killAllTracked, startUserInstance, waitFor, type UserApi, type UserInstance } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { TERMINAL_MOUNTED, postReport } from './support/post-report.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 240_000 });

let app: UserInstance;
let api: UserApi;
let record: string;
let nodeOptions: string;
/** Everything every run of the CLI printed. */
const printed: string[] = [];

/** Records each HTTP request of a CLI process: the method and the path. */
function recorderOf(file: string): string {
  return `import { appendFileSync } from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
const request = http.request;
http.request = function (...args) {
  appendFileSync(${JSON.stringify(file)}, \`\${args[0]?.method ?? 'GET'} \${args[0]?.path ?? String(args[0])}\\n\`);
  return request.apply(this, args);
};
syncBuiltinESMExports();
`;
}

beforeAll(async () => {
  app = await startUserInstance({ purpose: 'layout-wait' });
  record = join(app.root, 'http.log');
  const recorder = join(app.root, 'record.mjs');
  writeFileSync(record, '');
  writeFileSync(recorder, recorderOf(record));
  nodeOptions = `--import=${pathToFileURL(recorder).href}`;
  api = app.api(await app.cookie());
  expect((await api.post('/api/v3/layout/settings', { enabled: true })).status).toBe(200);
});

afterAll(async () => {
  await app.stop();
  await killAllTracked();
}, 240_000);

async function caw(args: readonly string[]) {
  const run = await app.runCli(args, { env: { NODE_OPTIONS: nodeOptions } });
  printed.push(run.stdout, run.stderr);
  return run;
}

const requests = (): string[] => readFileSync(record, 'utf8').split('\n').filter(Boolean);

function dataOf<T>(stdout: string, schema: z.ZodType<T>): T {
  const { data } = cliEnvelopeSchema(schema).parse(JSON.parse(stdout));
  if (data === null) throw new Error(`no data: ${stdout}`);
  return data;
}

let titles = 0;
/** A new proposal that changes the title of the terminal. */
async function propose(): Promise<{ id: string; candidateHash: string }> {
  titles += 1;
  const op = JSON.stringify({ op: 'set', panel: 'terminal', title: `Title ${String(titles)}` });
  const run = await caw(['layout', 'propose', '--op', op, '--request', 'name the terminal', '--json']);
  expect(run.code, run.stderr).toBe(0);
  const data = dataOf(run.stdout, LayoutStageDataSchema);
  expect(data.preview.url).toBe(`${app.baseUrl}/?preview=${data.proposal?.id ?? ''}`);
  const candidateHash = data.proposal?.candidateHash ?? null;
  if (data.proposal === null || candidateHash === null) throw new Error('no candidate');
  return { id: data.proposal.id, candidateHash };
}

const reads = (): number => requests().filter((line) => line === 'GET /api/v3/layout/report').length;

/** Starts `wait`, and resolves once it has seen the proposal pending and asked whether the app runs. */
async function waiting(id: string, seconds: number) {
  const before = reads();
  const done = caw(['layout', 'wait', id, '--timeout', String(seconds), '--json']);
  await waitFor(() => Promise.resolve(reads() > before ? true : null), {
    what: 'the wait to look at the app',
    timeoutMs: 60_000,
    intervalMs: 100,
  });
  return { done };
}

describe('the person decides', () => {
  it('wait returns applied', async () => {
    const proposal = await propose();
    const { done } = await waiting(proposal.id, 90);
    const applied = await api.post(`/api/v3/layout/proposals/${proposal.id}/apply`, {
      candidateHash: proposal.candidateHash,
    });
    expect(applied.status).toBe(200);
    const run = await done;
    expect(run.code, run.stderr).toBe(0);
    expect(dataOf(run.stdout, LayoutWaitDataSchema)).toMatchObject({
      status: 'applied',
      by: 'browser',
      layout: { id: 'default', hash: proposal.candidateHash },
    });
  });

  it('wait returns rejected', async () => {
    const proposal = await propose();
    const { done } = await waiting(proposal.id, 90);
    expect((await api.post(`/api/v3/layout/proposals/${proposal.id}/reject`, {})).status).toBe(200);
    const run = await done;
    expect(run.code).toBe(1);
    expect(dataOf(run.stdout, LayoutWaitDataSchema).status).toBe('rejected');
  });

  it('wait exits 4 at the deadline, and again when it is repeated', async () => {
    const proposal = await propose();
    for (const attempt of [1, 2]) {
      const run = await caw(['layout', 'wait', proposal.id, '--timeout', '1']);
      expect(run.code, `attempt ${String(attempt)}: ${run.stderr}`).toBe(4);
      expect(run.stdout).toContain(`proposal ${proposal.id}  still pending after`);
      expect(run.stdout).toContain('(exit 4)');
    }
  });
});

const activeHash = async (): Promise<string> => {
  const reply = await api.get('/api/v3/layout');
  const json = reply.json as { hash: string };
  return json.hash;
};

async function verify(args: readonly string[] = []) {
  const run = await caw(['layout', 'verify', ...args, '--json']);
  return { code: run.code, data: dataOf(run.stdout, LayoutVerifyDataSchema) };
}

describe('verify against posted reports', () => {
  it('answers no_client, ok, degraded and mismatch, and ok again once the browser catches up', async () => {
    const hash = await activeHash();
    expect(await verify()).toMatchObject({ code: 1, data: { verdict: 'no_client' } });

    await postReport(api, hash);
    expect(await verify(['--expect', hash])).toMatchObject({ code: 0, data: { verdict: 'ok', problems: [] } });

    await postReport(api, hash, {
      panels: [TERMINAL_MOUNTED, { id: 'projects', use: 'caw.projects', status: 'error' }],
    });
    expect(await verify()).toMatchObject({ code: 1, data: { verdict: 'degraded' } });

    await postReport(api, hash, { panels: [{ ...TERMINAL_MOUNTED, attached: 2 }] });
    expect(await verify()).toMatchObject({ code: 1, data: { verdict: 'mismatch' } });

    const before = reads();
    const catching = caw(['layout', 'verify', '--wait', '60', '--json']);
    await waitFor(() => Promise.resolve(reads() > before ? true : null), {
      what: 'the first look of verify',
      timeoutMs: 60_000,
      intervalMs: 100,
    });
    await postReport(api, hash);
    const run = await catching;
    expect(run.code, run.stderr).toBe(0);
    expect(dataOf(run.stdout, LayoutVerifyDataSchema)).toMatchObject({ verdict: 'ok', timedOut: false });
  });
});

describe('verify and a tab group', () => {
  it('AUD-24 is ok although the panel behind the tab is not mounted', async () => {
    const op = JSON.stringify({ op: 'add', use: 'caw.errors', into: 'projects' });
    const staged = await caw(['layout', 'propose', '--op', op, '--request', 'errors as a tab', '--json']);
    expect(staged.code, staged.stderr).toBe(0);
    const { proposal } = dataOf(staged.stdout, LayoutStageDataSchema);
    if (proposal === null) throw new Error('nothing staged');
    const applied = await api.post(`/api/v3/layout/proposals/${proposal.id}/apply`, {
      candidateHash: proposal.candidateHash,
    });
    expect(applied.status).toBe(200);
    const hash = await activeHash();
    const projects = { id: 'projects', use: 'caw.projects', status: 'mounted' as const };
    const errors = { id: 'errors', use: 'caw.errors', status: 'suspended' as const };

    await postReport(api, hash, { panels: [TERMINAL_MOUNTED, projects, errors] });
    expect(await verify(['--expect', hash])).toMatchObject({ code: 0, data: { verdict: 'ok', problems: [] } });

    await postReport(api, hash, { panels: [TERMINAL_MOUNTED, { ...projects, status: 'suspended' as const }, errors] });
    expect(await verify()).toMatchObject({ code: 1, data: { verdict: 'degraded' } });
  });
});

describe('what the command line did', () => {
  it('made reader GETs only', () => {
    const made = requests();
    expect(made).toEqual(expect.arrayContaining(['GET /api/v3/layout', 'GET /api/v3/layout/report']));
    // beside them only the identity probe of the running app
    const others = made.filter((line) => !/^GET \/api\/v3\/(layout|layout\/report|health)$/.test(line));
    expect(others).toEqual([]);
  });

  it('created, resumed, stopped and resized no terminal', async () => {
    const log = app.fakeLog();
    expect(log.count('start')).toBe(0);
    const sessions = await api.get('/api/v3/terminal/state');
    expect(sessions.json).toMatchObject({ sessions: [] });
  });

  it('printed no token, cookie, code or login URL', async () => {
    const token = readFileSync(join(app.root, 'mcs-home', 'instances', 'user', 'run', 'control.token'), 'utf8').trim();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const cookie = (await app.cookie()).split('=')[1] ?? '';
    expect(cookie.length).toBeGreaterThan(16);
    const text = printed.join('\n');
    expect(text).not.toContain(token);
    expect(text).not.toContain(cookie);
    expect(text).not.toMatch(/[?&#](code|token|ticket)=/);
  });
});
