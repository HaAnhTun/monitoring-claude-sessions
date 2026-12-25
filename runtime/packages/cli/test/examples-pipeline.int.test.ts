// The example corpus through the real pipeline (ADR 0130): each example layout is staged with `layout propose --example`,
// the scripted person applies it through the session routes, and what is applied validates clean; each op file applies on the
// layout it names; the invalid example stages nothing.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { cliEnvelopeSchema } from '@mcs/shared';
import { LayoutStageDataSchema } from '@mcs/shared/customize';
import { killAllTracked, startUserInstance, type UserApi, type UserInstance } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const EXAMPLES = resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  'skills',
  'monitoring-claude-sessions',
  'examples',
);

interface Entry {
  readonly id: string;
  readonly kind: string;
  readonly file: string;
  readonly base?: string;
}
const index = JSON.parse(readFileSync(join(EXAMPLES, 'index.json'), 'utf8')) as Entry[];
const layouts = index.filter((entry) => entry.kind === 'layout').map((entry) => entry.id);
const ops = index.filter((entry) => entry.kind === 'ops');

let app: UserInstance;
let api: UserApi;

beforeAll(async () => {
  app = await startUserInstance({ purpose: 'examples-pipeline' });
  api = app.api(await app.cookie());
  expect((await api.post('/api/v3/layout/settings', { enabled: true })).status).toBe(200);
});

afterAll(async () => {
  await app.stop();
  await killAllTracked();
}, 240_000);

const ValidationSchema = z.object({ findings: z.array(z.object({ severity: z.string(), code: z.string() })) });

/** Stages with one source and lets the person apply it. */
async function proposeAndApply(source: readonly string[]) {
  const run = await app.runCli(['layout', 'propose', ...source, '--request', 'try an example', '--json']);
  expect(run.code, `${run.stdout}${run.stderr}`).toBe(0);
  const { data } = cliEnvelopeSchema(LayoutStageDataSchema).parse(JSON.parse(run.stdout));
  const hash = data?.proposal?.candidateHash ?? null;
  if (data?.proposal === null || data === null || hash === null) throw new Error(`nothing staged: ${run.stdout}`);
  expect(data.findings.filter((one) => one.severity !== 'info')).toEqual([]);
  const applied = await api.post(`/api/v3/layout/proposals/${data.proposal.id}/apply`, { candidateHash: hash });
  expect(applied.status).toBe(200);
  return data;
}

/** `layout validate` of the applied layout, which has no error and no warning. */
async function expectClean(id: string): Promise<void> {
  const shown = await api.get('/api/v3/layout');
  expect(z.object({ document: z.object({ id: z.string() }) }).parse(shown.json).document.id).toBe(id);
  const run = await app.runCli(['layout', 'validate', id, '--json']);
  expect(run.code, `${run.stdout}${run.stderr}`).toBe(0);
  const { data } = cliEnvelopeSchema(ValidationSchema).parse(JSON.parse(run.stdout));
  expect(data?.findings.filter((one) => one.severity !== 'info')).toEqual([]);
}

describe('the examples through propose and apply', () => {
  it.each(layouts)('the layout %s is staged, drawn as its golden, applied and clean', async (name) => {
    const data = await proposeAndApply(['--example', name]);
    const golden = readFileSync(join(EXAMPLES, 'layouts', `${name}.wireframe.txt`), 'utf8');
    expect(`${(data.wireframe ?? '').trimEnd()}\n`).toBe(golden);
    await expectClean(name);
  });

  it.each(ops)('the ops of $file apply on $base', async ({ file, base }) => {
    if (base === undefined) throw new Error(`${file} names no base`);
    await proposeAndApply(['--example', base]);
    await proposeAndApply(['--ops-file', join(EXAMPLES, file)]);
    await expectClean(base);
  });

  it('the invalid example stages nothing and prints its findings', async () => {
    const file = join(EXAMPLES, 'layouts-invalid', 'four-agents-first-draft.json');
    const run = await app.runCli(['layout', 'propose', '--doc', file, '--request', 'four agents', '--json']);
    expect(run.code).toBe(1);
    const { data } = cliEnvelopeSchema(LayoutStageDataSchema).parse(JSON.parse(run.stdout));
    expect(data?.staged).toBe(false);
    const codes = data?.findings.map((one) => one.code) ?? [];
    expect(codes).toEqual(expect.arrayContaining(['panel_type_unknown', 'terminals_visible_limit']));
  });
});
