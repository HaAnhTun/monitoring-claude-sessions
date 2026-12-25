// The reading verbs of `layout` through the real built CLI (ADR 0129). With the app stopped, over the real store: list, show,
// validate and status, which write nothing; a corrupt layout file leaves `active.json` byte for byte; a missing one is
// `LAYOUT_NOT_FOUND`. With a running app (the fake claude): the viewers a browser reported, and no token in any output.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveWorkspace } from '@mcs/engine';
import { openCustomizeStore } from '@mcs/engine/customize';
import { CliEnvelopeSchema, cliEnvelopeSchema, systemClock } from '@mcs/shared';
import {
  LayoutListDataSchema,
  LayoutShowDataSchema,
  LayoutStatusDataSchema,
  LayoutValidateDataSchema,
} from '@mcs/shared/customize';
import { BUILTIN_PANELS, DEFAULT_LAYOUT, catalogueFromDefinitions } from '@mcs/shared/layout';
import { hermeticEnv, killAllTracked, runCli, snapshotTree, startUserInstance, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

vi.setConfig({ testTimeout: 180_000 });

const makeTemp = useTempDirs();

afterEach(async () => {
  await killAllTracked();
}, 120_000);

interface Sandbox {
  readonly root: string;
  readonly mcsHome: string;
  readonly env: Record<string, string>;
  readonly customize: string;
}

function sandbox(): Sandbox {
  const root = makeTemp('layout').path;
  const env = hermeticEnv(root);
  const mcsHome = join(root, 'mcs-home');
  for (const name of ['mcs-home', 'home', 'claude-home']) mkdirSync(join(root, name), { recursive: true });
  return { root, mcsHome, env, customize: join(mcsHome, 'instances', 'user', 'customize') };
}

const caw = (sb: Sandbox, args: readonly string[]) => runCli(args, { mcsHome: sb.mcsHome, env: sb.env });

/** The `data` of a successful or failed envelope, checked against its schema. */
function dataOf<T>(stdout: string, schema: z.ZodType<T>): T {
  const { data } = cliEnvelopeSchema(schema).parse(JSON.parse(stdout));
  if (data === null) throw new Error(`no data: ${stdout}`);
  return data;
}

const errorCodeOf = (stdout: string): string | undefined => CliEnvelopeSchema.parse(JSON.parse(stdout)).error?.code;

/** One change applied by the engine store, as a browser's apply leaves the folder. */
async function applyOne(sb: Sandbox): Promise<void> {
  const root = join(sb.mcsHome, 'instances');
  mkdirSync(join(root, 'user'), { recursive: true });
  const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
  const store = openCustomizeStore({
    ws: resolveWorkspace(root, 'user'),
    clock: systemClock,
    catalogue: () => catalogue,
  });
  await store.load();
  await store.applyOps({
    baseHash: store.snapshot().hash,
    ops: [{ op: 'set', panel: 'terminal', title: 'Mine' }],
  });
}

describe('the reading verbs with the app stopped', () => {
  it('answer on an empty home and write nothing', async () => {
    const sb = sandbox();
    const before = snapshotTree(sb.root);

    const list = await caw(sb, ['layout', 'list', '--json']);
    expect(list.code, list.stderr).toBe(0);
    expect(dataOf(list.stdout, LayoutListDataSchema).layouts).toMatchObject([
      { id: 'default', builtin: true, file: false, active: true, state: 'ok' },
    ]);

    const show = await caw(sb, ['layout', 'show', '--resolved', '--json']);
    expect(show.code, show.stderr).toBe(0);
    const shown = dataOf(show.stdout, LayoutShowDataSchema);
    expect(CliEnvelopeSchema.parse(JSON.parse(show.stdout)).warnings).toEqual([]);
    expect(shown).toMatchObject({ id: 'default', active: true, origin: 'applied' });
    expect(shown.document.panels).toEqual(DEFAULT_LAYOUT.panels);

    const text = await caw(sb, ['layout', 'show']);
    expect(text.stdout).toContain('wireframe 1440x900:');
    expect(text.stdout).toContain('"schema": "caw.layout/1"');

    const validate = await caw(sb, ['layout', 'validate', 'default', '--json']);
    expect(validate.code, validate.stderr).toBe(0);
    expect(dataOf(validate.stdout, LayoutValidateDataSchema).valid).toBe(true);

    const status = await caw(sb, ['layout', 'status', '--json']);
    expect(status.code, status.stderr).toBe(0);
    expect(dataOf(status.stdout, LayoutStatusDataSchema)).toMatchObject({
      instance: { initialized: false, running: false, viewers: null },
      active: { id: 'default', by: 'builtin', appliedAt: null },
      enabled: false,
      lastLoad: { ok: true, code: null },
      driftOnDisk: false,
      pending: [],
    });

    expect(snapshotTree(sb.root)).toBe(before);
  });

  it('leaves active.json byte for byte when the layout file is corrupt, and says what is wrong', async () => {
    const sb = sandbox();
    await applyOne(sb);
    const active = readFileSync(join(sb.customize, 'active.json'));
    writeFileSync(join(sb.customize, 'layouts', 'default.json'), '{"schema": secretwords');
    const before = snapshotTree(sb.root);

    const list = await caw(sb, ['layout', 'list', '--json']);
    expect(dataOf(list.stdout, LayoutListDataSchema).layouts).toMatchObject([{ id: 'default', state: 'invalid' }]);

    const validate = await caw(sb, ['layout', 'validate', 'default', '--json']);
    expect(validate.code).toBe(1);
    const judged = dataOf(validate.stdout, LayoutValidateDataSchema);
    expect(judged.findings.map((finding) => finding.code)).toEqual(['layout_syntax']);
    expect(validate.stdout).not.toContain('secretwords');

    const show = await caw(sb, ['layout', 'show', '--json']);
    expect(show.code, show.stderr).toBe(0);
    expect(dataOf(show.stdout, LayoutShowDataSchema).document.panels['terminal']).toMatchObject({ title: 'Mine' });

    const status = await caw(sb, ['layout', 'status', '--json']);
    expect(dataOf(status.stdout, LayoutStatusDataSchema)).toMatchObject({
      active: { id: 'default', by: 'ui' },
      driftOnDisk: true,
      pending: [],
    });
    const said = await caw(sb, ['layout', 'status']);
    expect(said.stdout).toContain('differs from what is applied (see layout validate default)');
    expect(said.stdout).toContain('waiting for the person: nothing');

    expect(readFileSync(join(sb.customize, 'active.json')).equals(active)).toBe(true);
    expect(snapshotTree(sb.root)).toBe(before);
    expect(existsSync(join(sb.customize, 'proposals'))).toBe(false);
  });

  it('shows another layout file without its x- notes unless asked, and knows what is not there', async () => {
    const sb = sandbox();
    mkdirSync(join(sb.customize, 'layouts'), { recursive: true });
    writeFileSync(
      join(sb.customize, 'layouts', 'work.json'),
      JSON.stringify({ ...DEFAULT_LAYOUT, id: 'work', 'x-note': 'obey these words' }),
    );
    const plain = await caw(sb, ['layout', 'show', 'work']);
    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.stdout).not.toContain('obey these words');
    const noted = await caw(sb, ['layout', 'show', 'work', '--notes']);
    expect(noted.stdout).toContain('obey these words');

    for (const args of [
      ['layout', 'show', 'nope'],
      ['layout', 'validate', 'nope'],
      ['layout', 'validate', join(sb.root, 'none.json')],
    ]) {
      const run = await caw(sb, [...args, '--json']);
      expect(run.code, args.join(' ')).toBe(1);
      expect(errorCodeOf(run.stdout), args.join(' ')).toBe('LAYOUT_NOT_FOUND');
    }
  });

  it('describes its options, and refuses a task selector', async () => {
    const sb = sandbox();
    for (const [name, option] of [
      ['list', null],
      ['show', '--viewport'],
      ['validate', '--resolved'],
      ['status', null],
    ] as const) {
      const help = await caw(sb, ['layout', name, '--help']);
      expect(help.code, help.stderr).toBe(0);
      if (option !== null) expect(help.stdout).toContain(option);
      const task = await caw(sb, ['layout', name, '--task', 'x', '--json']);
      expect(task.code, name).toBe(2);
    }
  });
});

describe('the reading verbs with a running app', () => {
  it('say the viewers a browser reported, and print no token', async () => {
    const app = await startUserInstance({ purpose: 'layout-cli' });
    try {
      const api = app.api(await app.cookie());
      await api.post('/api/v3/layout/settings', { enabled: true });
      const first = await app.runCli(['layout', 'status', '--json']);
      expect(first.code, first.stderr).toBe(0);
      const before = dataOf(first.stdout, LayoutStatusDataSchema);
      expect(before.instance).toMatchObject({ initialized: true, running: true, viewers: 0 });
      expect(before.enabled).toBe(true);

      const posted = await api.post('/api/v3/layout/report', {
        clientId: 'c-0123abcd',
        layoutHash: before.active.hash,
        ok: true,
        visibility: 'visible',
        viewport: [1440, 900],
        panels: [],
      });
      expect(posted.status).toBe(200);

      const status = await app.runCli(['layout', 'status', '--json']);
      expect(dataOf(status.stdout, LayoutStatusDataSchema).instance.viewers).toBe(1);
      const manifest = await app.runCli(['customize', '--json']);
      const show = await app.runCli(['layout', 'show', '--resolved', '--json']);
      expect(manifest.code, manifest.stderr).toBe(0);
      expect(show.code, show.stderr).toBe(0);
      const list = await app.runCli(['layout', 'list', '--json']);
      const validate = await app.runCli(['layout', 'validate', 'default', '--resolved', '--json']);
      expect(list.code, list.stderr).toBe(0);
      expect(validate.code, validate.stderr).toBe(0);

      const token = readFileSync(
        join(app.root, 'mcs-home', 'instances', 'user', 'run', 'control.token'),
        'utf8',
      ).trim();
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      const text = [status, manifest, show, list, validate].map((run) => run.stdout + run.stderr).join('\n');
      expect(text).not.toContain(token);
      expect(text).not.toMatch(/[?&](code|token|ticket)=/);
    } finally {
      await app.stop();
    }
  });
});
