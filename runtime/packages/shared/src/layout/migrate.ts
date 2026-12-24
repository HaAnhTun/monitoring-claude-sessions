// The migration chain of the layout format. Version 1 is the first, so the chain is empty.
import { makeFinding, type Finding } from './findings.ts';
import { isPlainObject } from './json.ts';

export interface Migration {
  /** The version the migration reads; it writes `from + 1`. */
  readonly from: number;
  migrate(raw: Record<string, unknown>): Record<string, unknown>;
}

export const LAYOUT_MIGRATIONS: readonly Migration[] = [];

const CURRENT_VERSION = 1;
const SCHEMA_RE = /^caw\.layout\/([1-9]\d{0,8})$/;

export type MigrationResult = { ok: true; value: unknown } | { ok: false; finding: Finding };

/**
 * A newer version is refused, never guessed. A value without a `schema` string passes unchanged: the document schema says
 * what is wrong with it.
 */
export function migrateLayout(raw: unknown): MigrationResult {
  if (!isPlainObject(raw) || typeof raw['schema'] !== 'string') return { ok: true, value: raw };
  const version = SCHEMA_RE.exec(raw['schema'])?.[1];
  if (version === undefined) return { ok: false, finding: makeFinding('schema_unknown', '/schema') };
  if (Number(version) > CURRENT_VERSION) return { ok: false, finding: makeFinding('schema_newer', '/schema') };
  let value = raw;
  for (const step of LAYOUT_MIGRATIONS) {
    if (step.from >= Number(version)) value = step.migrate(value);
  }
  return { ok: true, value };
}
