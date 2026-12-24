// The two conversions of a workspace, killed halfway (05 4.9, 01 4.13, ADR 0009, ADR 0068): `upgrade --yes` leaves the old
// database or the migrated one, with its backup, and a rerun finishes; `migrate-workspace --apply` leaves the old
// `config.json` or the new one, never a mixture, with a backup of the old files, and a rerun finishes. The kill is a real
// hard kill of the process that runs the operation, at a point the test names (`_conversion.ts`).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { opsBackup, opsInstanceUpgrade, opsMigrate, type UpgradeStep } from '@mcs/engine';
import { RUNTIME_VERSION } from '@mcs/shared';
import { buildRepo, hermeticEnv, snapshotTree, useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { buildShape } from '../../packages/engine/test/fixtures/migrate-shapes.ts';
import {
  EXTRA_STEP,
  OLD_RUNTIME,
  dbState,
  migrationsWith,
  olderInstance,
  opContext,
  runKilled,
  type KillPoint,
} from './_conversion.ts';
import { SLUG, type Rig } from './_rig.ts';

const makeTemp = useTempDirs();

const instanceOf = (dir: string): { runtimeVersion: string; dbSchemaVersion: number } =>
  JSON.parse(readFileSync(path.join(dir, 'instance.json'), 'utf8')) as {
    runtimeVersion: string;
    dbSchemaVersion: number;
  };

/** The number of `upgrade` backups; every one of them must verify. */
async function upgradeBackups(rig: Rig): Promise<number> {
  const listed = await opsBackup.list(opContext(rig.repo, rig.env), { task: SLUG, verify: true });
  const own = listed.backups.filter((backup) => backup.id.endsWith('-upgrade'));
  expect(own.map((backup) => backup.verified)).toEqual(own.map(() => true));
  return own.length;
}

describe('upgrade --yes killed halfway', () => {
  const POINTS: readonly (readonly [UpgradeStep, number, readonly number[], string])[] = [
    // step at which it dies, backups it leaves, schema versions of the database, runtime of instance.json
    ['backup', 0, [1], OLD_RUNTIME],
    ['migrate', 1, [1], OLD_RUNTIME],
    ['integrity', 1, [1, 2], OLD_RUNTIME],
    ['instance', 1, [1, 2], OLD_RUNTIME],
    ['audit', 1, [1, 2], RUNTIME_VERSION],
  ];

  it.each(POINTS)(
    'before "%s": the database is whole, old or migrated, and a rerun finishes',
    async (step, backups, versions, runtimeVersion) => {
      const rig = await olderInstance('res-upgrade-kill');
      const migrations = migrationsWith(path.join(rig.root, 'migrations'), { '0002_probe_table.sql': EXTRA_STEP });
      await runKilled(
        rig.root,
        rig.env,
        rig.repo,
        { op: 'upgrade', task: SLUG, migrationsDir: migrations.href },
        { step },
      );

      expect(dbState(rig.dbPath)).toEqual({ integrity: 'ok', versions, usageRows: 1 });
      expect(instanceOf(rig.dir).runtimeVersion).toBe(runtimeVersion);
      expect(await upgradeBackups(rig)).toBe(backups);

      const ctx = opContext(rig.repo, rig.env);
      const again = await opsInstanceUpgrade.run(
        ctx,
        { task: SLUG, yes: true },
        { migrations: { migrationsDir: migrations } },
      );
      expect(again.exitCode).toBe(0);
      expect(again.outcome).toBe(runtimeVersion === RUNTIME_VERSION ? 'current' : 'upgraded');
      expect(dbState(rig.dbPath)).toEqual({ integrity: 'ok', versions: [1, 2], usageRows: 1 });
      expect(instanceOf(rig.dir)).toMatchObject({ runtimeVersion: RUNTIME_VERSION, dbSchemaVersion: 2 });
    },
    90_000,
  );
});

// shape D is a workspace from before 4.0 whose patterns change, so every part of the conversion happens
const SHAPE_SLUG = 'shape-d';

interface Legacy {
  readonly root: string;
  readonly repo: string;
  readonly ws: string;
  readonly env: Record<string, string>;
  readonly before: Map<string, Buffer>;
  readonly converted: string;
}

const KEPT = ['task.json', 'config.json', 'audit/changes.md'] as const;

function filesOf(ws: string): Map<string, Buffer> {
  return new Map(
    KEPT.filter((name) => existsSync(path.join(ws, name))).map((name) => [name, readFileSync(path.join(ws, name))]),
  );
}

/** A pre-4.0 workspace, and the `config.json` that an undisturbed conversion of the same workspace writes. */
async function legacy(): Promise<Legacy> {
  const root = makeTemp('res-migrate-kill').path;
  const { repo } = buildRepo(path.join(root, 'repo'));
  const ws = buildShape(repo, 'D');
  const { repo: twin } = buildRepo(path.join(root, 'twin'));
  const twinWs = buildShape(twin, 'D');
  const env = hermeticEnv(root);
  const report = await opsMigrate.apply(opContext(twin, env), { task: SHAPE_SLUG });
  expect(report.verdict).toBe('needs-migration');
  const converted = readFileSync(path.join(twinWs, 'config.json'), 'utf8');
  return { root, repo, ws, env, before: filesOf(ws), converted };
}

const migrateBackups = (ws: string): string[] => {
  const dir = path.join(ws, 'data', 'backups');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.startsWith('pre-migrate-'))
    .sort()
    .map((name) => path.join(dir, name));
};

const auditEntries = (ws: string): number =>
  readFileSync(path.join(ws, 'audit', 'changes.md'), 'utf8').split('| migrate-workspace').length - 1;

describe('migrate-workspace --apply killed halfway', () => {
  // the backup writes a `config.json` of its own first: the second rename to that name is the conversion
  const POINTS: readonly (readonly [string, KillPoint, 'old' | 'new', 'partial' | 'complete'])[] = [
    ['before the backup copy of config.json is in place', { rename: 'config.json', when: 'before' }, 'old', 'partial'],
    ['before the new config.json is in place', { rename: 'config.json', when: 'before', nth: 2 }, 'old', 'complete'],
    ['after the new config.json is in place', { rename: 'config.json', when: 'after', nth: 2 }, 'new', 'complete'],
    ['before instance.json is in place', { rename: 'instance.json', when: 'before' }, 'new', 'complete'],
    ['after instance.json is in place', { rename: 'instance.json', when: 'after' }, 'new', 'complete'],
    ['while the converted configuration is checked', { step: 'resolve' }, 'new', 'complete'],
  ];

  it.each(POINTS)(
    '%s: config.json is the old or the new file, the backup holds the old ones, and a rerun finishes',
    async (_name, kill, config, backupState) => {
      const w = await legacy();
      await runKilled(w.root, w.env, w.repo, { op: 'migrate-workspace', task: SHAPE_SLUG }, kill);

      const old = w.before.get('config.json')?.toString('utf8');
      expect(readFileSync(path.join(w.ws, 'config.json'), 'utf8')).toBe(config === 'old' ? old : w.converted);
      const [backup, ...others] = migrateBackups(w.ws);
      expect(others).toEqual([]);
      if (backup === undefined) throw new Error('no backup folder');
      // every file the folder holds is a whole copy of the file it was made from
      for (const [name, bytes] of w.before) {
        const copy = path.join(backup, name);
        if (backupState === 'complete' || existsSync(copy)) expect(readFileSync(copy).equals(bytes), name).toBe(true);
      }

      const ctx = opContext(w.repo, w.env);
      const rerun = await opsMigrate.apply(ctx, { task: SHAPE_SLUG });
      expect(rerun.verdict).not.toBe('blocked');
      expect(readFileSync(path.join(w.ws, 'config.json'), 'utf8')).toBe(w.converted);
      expect(existsSync(path.join(w.ws, 'instance.json'))).toBe(true);
      // a kill after instance.json leaves nothing for the rerun to do, so no audit entry is ever written for it
      expect(auditEntries(w.ws)).toBe(rerun.verdict === 'current' ? 0 : 1);

      const tree = snapshotTree(w.ws);
      expect((await opsMigrate.apply(ctx, { task: SHAPE_SLUG })).verdict).toBe('current');
      expect(snapshotTree(w.ws)).toEqual(tree);
    },
    90_000,
  );
});
