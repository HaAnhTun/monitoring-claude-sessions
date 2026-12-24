// An instance that an older runtime left is brought up to date by `upgrade` (05 4.9 `upgrade-migrations`, 01 5.4, ADR 0009,
// ADR 0021): the frozen database of every released schema version migrates with its rows, the backup comes first; a
// database newer than the runtime and an applied migration that was edited since are refused with their codes, and nothing
// is written. The runtime of these tests ships one migration more than the real one (`_conversion.ts`).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isDbError, openSqlite, opsBackup, opsInstanceUpgrade, type UpgradeDeps } from '@mcs/engine';
import { RUNTIME_VERSION } from '@mcs/shared';
import { describe, expect, it } from 'vitest';

import { EXTRA_STEP, ageInstance, dbState, instanceContext, migrationsWith, opContext } from './_conversion.ts';
import { SLUG, createRig, type Rig } from './_rig.ts';

const FIXTURES = fileURLToPath(new URL('../../packages/engine/test/fixtures/db/', import.meta.url));
const RELEASED = readdirSync(FIXTURES).filter((name) => /^v\d+\.db$/.test(name));
const STEP = { '0002_probe_table.sql': EXTRA_STEP };
const TABLES = ['projects', 'sessions', 'usage', 'events'] as const;

/** A workspace whose database is a copy of a released fixture, as the runtime that wrote it left it. */
async function released(fixture: string): Promise<Rig> {
  const rig = await createRig('res-upgrade');
  mkdirSync(path.dirname(rig.dbPath), { recursive: true });
  copyFileSync(path.join(FIXTURES, fixture), rig.dbPath);
  const db = openSqlite(rig.dbPath, { readonly: true, fileMustExist: true, timeoutMs: 5000 });
  try {
    const row = db.prepare<{ value: string }>("SELECT value FROM meta WHERE key = 'instance_id'").get();
    ageInstance(rig, row?.value);
  } finally {
    db.close();
  }
  return rig;
}

function rowCounts(file: string): Record<string, number> {
  const db = openSqlite(file, { readonly: true, fileMustExist: true, timeoutMs: 5000 });
  try {
    return Object.fromEntries(
      TABLES.map((table) => [table, db.prepare<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? -1]),
    );
  } finally {
    db.close();
  }
}

const backupsOf = (rig: Rig): string[] => {
  const dir = path.join(rig.dir, 'data', 'backups');
  return existsSync(dir) ? readdirSync(dir) : [];
};

function upgrade(rig: Rig, migrationsDir?: URL, deps: UpgradeDeps = {}) {
  return opsInstanceUpgrade.run(
    opContext(rig.repo, rig.env),
    { task: SLUG, yes: true },
    { ...deps, ...(migrationsDir === undefined ? {} : { migrations: { migrationsDir } }) },
  );
}

const codeOf = (error: unknown): unknown => (error as { code?: unknown }).code;

describe('the database of a released runtime', () => {
  it.each(RELEASED)(
    '%s: is backed up before the first change, then migrated with every row',
    async (fixture) => {
      const rig = await released(fixture);
      const migrations = migrationsWith(path.join(rig.root, 'migrations'), STEP);
      const rows = rowCounts(rig.dbPath);
      expect(Object.values(rows).every((n) => n > 0)).toBe(true);
      const beforeMigrating: unknown[] = [];

      const result = await upgrade(rig, migrations, {
        beforeStep: (step) => {
          if (step !== 'migrate') return;
          beforeMigrating.push(backupsOf(rig).length, dbState(rig.dbPath).versions);
        },
      });

      expect(beforeMigrating).toEqual([1, [1]]);
      expect(result).toMatchObject({ outcome: 'upgraded', integrity: 'ok', exitCode: 0 });
      expect(dbState(rig.dbPath).versions).toEqual([1, 2]);
      expect(rowCounts(rig.dbPath)).toEqual(rows);
      expect(JSON.parse(readFileSync(path.join(rig.dir, 'instance.json'), 'utf8'))).toMatchObject({
        runtimeVersion: RUNTIME_VERSION,
        dbSchemaVersion: 2,
      });
      const backup = path.join(rig.dir, 'data', 'backups', backupsOf(rig)[0] ?? '');
      expect(rowCounts(path.join(backup, 'monitor.db'))).toEqual(rows);
      expect(dbState(path.join(backup, 'monitor.db')).versions).toEqual([1]);
      const listed = await opsBackup.list(opContext(rig.repo, rig.env), { task: SLUG, verify: true });
      expect(listed.backups.map((row) => row.verified)).toEqual([true]);
    },
    60_000,
  );
});

describe('what the runtime refuses', () => {
  it('a database newer than the runtime: DB_NEWER_THAN_RUNTIME, no backup, no byte changed, no start', async () => {
    const rig = await released('v1.db');
    const migrations = migrationsWith(path.join(rig.root, 'migrations'), STEP);
    await upgrade(rig, migrations);
    ageInstance(rig, '00000000-0000-4000-8000-000000000001');
    const bytes = readFileSync(rig.dbPath);
    const kept = backupsOf(rig);

    const refused = await upgrade(rig).catch((error: unknown) => error);

    expect(codeOf(refused)).toBe('DB_NEWER_THAN_RUNTIME');
    expect(readFileSync(rig.dbPath).equals(bytes)).toBe(true);
    expect(backupsOf(rig)).toEqual(kept);
    const started = await instanceContext(rig).catch((error: unknown) => error);
    expect(codeOf(started), String(started)).toBe('DB_NEWER_THAN_RUNTIME');
    expect(readFileSync(rig.dbPath).equals(bytes)).toBe(true);
  }, 60_000);

  it.each(['0001_initial.sql', '0002_probe_table.sql'])(
    'an edited copy of the applied %s: refused for its checksum, nothing written',
    async (edited) => {
      const rig = await released('v1.db');
      const shipped = migrationsWith(path.join(rig.root, 'migrations'), STEP);
      await upgrade(rig, shipped);
      ageInstance(rig, '00000000-0000-4000-8000-000000000001');
      const text = readFileSync(new URL(edited, shipped), 'utf8');
      const changed = migrationsWith(path.join(rig.root, 'edited'), {
        ...STEP,
        [edited]: `${text}-- edited after it was applied\n`,
      });
      const bytes = readFileSync(rig.dbPath);
      const kept = backupsOf(rig);

      const refused = await upgrade(rig, changed).catch((error: unknown) => error);

      expect(codeOf(refused)).toBe('DB_ERROR');
      expect(String(refused)).toContain('was edited after it was applied');
      expect(isDbError((refused as Error).cause, 'migration_checksum_mismatch')).toBe(true);
      expect(readFileSync(rig.dbPath).equals(bytes)).toBe(true);
      expect(backupsOf(rig)).toEqual(kept);
    },
    60_000,
  );
});
