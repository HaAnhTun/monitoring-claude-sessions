// `customize`, `customize catalog` and `customize schema` through the real built CLI (ADR 0128, 0129), on an empty hermetic
// home with the app stopped: nothing is written, the manifest is valid and under its limit, the guide under its own, and a
// broken customization folder still answers with `degraded`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CliEnvelopeSchema, cliEnvelopeSchema } from '@mcs/shared';
import { CUSTOMIZE_BUDGETS, CustomizeManifestSchema, SchemaDataSchema } from '@mcs/shared/customize';
import { hermeticEnv, killAllTracked, runCli, snapshotTree, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 120_000 });

const makeTemp = useTempDirs();

afterEach(async () => {
  await killAllTracked();
}, 120_000);

interface Sandbox {
  readonly root: string;
  readonly mcsHome: string;
  readonly env: Record<string, string>;
  readonly instance: string;
}

function sandbox(): Sandbox {
  const root = makeTemp('customize').path;
  const env = hermeticEnv(root);
  const mcsHome = join(root, 'mcs-home');
  // the folders of the sandbox exist before the snapshot, so that a command that makes one is seen
  for (const name of ['mcs-home', 'home', 'claude-home']) mkdirSync(join(root, name), { recursive: true });
  return { root, mcsHome, env, instance: join(mcsHome, 'instances', 'user') };
}

const caw = (sb: Sandbox, args: readonly string[]) => runCli(args, { mcsHome: sb.mcsHome, env: sb.env });

const envelopeOf = (stdout: string) => CliEnvelopeSchema.parse(JSON.parse(stdout));

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

describe('customize on an empty home', () => {
  it('prints the guide and the manifest, writes nothing and stays under the limits', async () => {
    const sb = sandbox();
    const before = snapshotTree(sb.root);

    const guide = await caw(sb, ['customize']);
    expect(guide.code, guide.stderr).toBe(0);
    expect(bytes(guide.stdout)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.guide);
    expect(guide.stdout).toContain('[customize contract 1 / caw.layout/1 / caw ');

    const json = await caw(sb, ['customize', '--json']);
    expect(json.code, json.stderr).toBe(0);
    expect(bytes(json.stdout)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.manifest);
    const envelope = cliEnvelopeSchema(CustomizeManifestSchema).parse(JSON.parse(json.stdout));
    // the suggested `--task default` is an unknown option here, so the note about the old default scope is not given
    expect(envelope.warnings).toEqual([]);
    expect(envelope.data).toMatchObject({
      health: 'ok',
      instance: { initialized: false, running: false, url: null, viewers: null },
      active: { layout: 'default', builtin: true },
      pending: { proposals: 0, driftOnDisk: false },
    });

    expect(snapshotTree(sb.root)).toBe(before);
  });

  it('answers the catalogue and the schemas, and writes nothing', async () => {
    const sb = sandbox();
    const before = snapshotTree(sb.root);
    const runs = [
      ['customize', 'catalog'],
      ['customize', 'catalog', 'panels', 'caw.terminal'],
      ['customize', 'catalog', 'limits'],
      ['customize', 'catalog', 'sources'],
      ['customize', 'catalog', 'sources', 'agents'],
      ['customize', 'catalog', 'examples'],
      ['customize', 'schema'],
    ];
    for (const args of runs) {
      const run = await caw(sb, [...args, '--json']);
      expect(run.code, `${args.join(' ')}: ${run.stderr}`).toBe(0);
      expect(envelopeOf(run.stdout)).toMatchObject({ ok: true, command: args.slice(0, 2).join(' ') });
    }
    const schema = await caw(sb, ['customize', 'schema', 'layout', '--json']);
    expect(cliEnvelopeSchema(SchemaDataSchema).parse(JSON.parse(schema.stdout)).data?.name).toBe('layout');
    const text = await caw(sb, ['customize', 'schema', 'ops']);
    expect(text.stdout.trimEnd().split('\n')).toHaveLength(1);
    expect(snapshotTree(sb.root)).toBe(before);
  });

  it('refuses a task selector, an unknown section and an unknown name', async () => {
    const sb = sandbox();
    for (const args of [
      ['customize', '--repo', sb.root],
      ['customize', '--section', 'mod'],
      ['customize', 'catalog', 'permissions'],
      ['customize', 'schema', 'nope'],
    ]) {
      const run = await caw(sb, [...args, '--json']);
      expect(run.code, args.join(' ')).toBe(2);
      expect(envelopeOf(run.stdout).error?.code).toBe('USAGE');
    }
  });
});

describe('a broken customization folder', () => {
  it('still gives the manifest, degraded, and leaves the files as they are', async () => {
    const sb = sandbox();
    const folder = join(sb.instance, 'customize');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'active.json'), '{ not json');
    const before = snapshotTree(sb.root);

    const run = await caw(sb, ['customize', '--json']);
    expect(run.code, run.stderr).toBe(0);
    const { data } = cliEnvelopeSchema(CustomizeManifestSchema).parse(JSON.parse(run.stdout));
    expect(data?.health).toBe('degraded');
    expect(data?.active.layout).toBe('default');
    expect(data?.next[0]).toContain('layout status');
    expect(readFileSync(join(folder, 'active.json'), 'utf8')).toBe('{ not json');
    expect(snapshotTree(sb.root)).toBe(before);
  });

  it('still answers when the folder is a file', async () => {
    const sb = sandbox();
    mkdirSync(sb.instance, { recursive: true });
    writeFileSync(join(sb.instance, 'customize'), 'not a folder');
    const run = await caw(sb, ['customize', '--json']);
    expect(run.code, run.stderr).toBe(0);
    const { data } = cliEnvelopeSchema(CustomizeManifestSchema).parse(JSON.parse(run.stdout));
    expect(data?.health).toBe('degraded');
  });
});
