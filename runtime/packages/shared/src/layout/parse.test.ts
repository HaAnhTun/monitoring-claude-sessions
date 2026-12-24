// FIXTURE: invented data for tests (packages/shared/test/fixtures/layout/v1).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';

import { describe, expect, it } from 'vitest';

import { layoutHashInput } from './canonical.ts';
import { LAYOUT_MAX_BYTES, FINDINGS_MAX } from './limits.ts';
import { LAYOUT_MIGRATIONS, migrateLayout } from './migrate.ts';
import { parseLayoutText, parseLayoutValue } from './parse.ts';
import { checkStructure } from './structure.ts';

const V1 = new URL('../../test/fixtures/layout/v1/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, V1), 'utf8');
const VALID = readdirSync(new URL('valid/', V1)).sort();

const BOM = String.fromCodePoint(0xfeff);

function hashOf(text: string): string {
  const parsed = parseLayoutText(text);
  if (!parsed.ok) throw new Error(`fixture does not parse: ${JSON.stringify(parsed.findings)}`);
  return `sha256:${createHash('sha256').update(layoutHashInput(parsed.doc), 'utf8').digest('hex')}`;
}

/** The codes of a text: the parse findings, or the structure findings of the parsed document. */
export function codesOf(text: string): string[] {
  const parsed = parseLayoutText(text);
  const findings = parsed.ok ? checkStructure(parsed.doc) : parsed.findings;
  return [...new Set(findings.map((f) => f.code))].sort();
}

function permuted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(permuted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, inner]) => [key, permuted(inner)]),
  );
}

describe('layout parsing over the v1 corpus', () => {
  const hashes = new Map(Object.entries(JSON.parse(read('hashes.json')) as Record<string, string>));
  const expected = JSON.parse(read('invalid/expected.json')) as Record<string, string[]>;

  it('LAY-L1a parses every valid fixture without a finding', () => {
    expect(VALID.length).toBeGreaterThanOrEqual(5);
    for (const name of VALID) {
      const errors = codesOf(read(`valid/${name}`)).filter((code) => code !== 'panel_unplaced');
      expect(errors, name).toEqual([]);
    }
  });

  it('LAY-L1a gives each invalid fixture exactly its finding codes', () => {
    const files = readdirSync(new URL('invalid/', V1)).filter((name) => name !== 'expected.json');
    expect(files.sort()).toEqual(Object.keys(expected).sort());
    for (const [name, codes] of Object.entries(expected)) expect(codesOf(read(`invalid/${name}`)), name).toEqual(codes);
  });

  it('LAY-L1a keeps the hash goldens under key permutation, CRLF and a BOM', () => {
    expect([...hashes.keys()].sort()).toEqual(VALID);
    for (const name of VALID) {
      const text = read(`valid/${name}`);
      const golden = hashes.get(name);
      const shuffled = JSON.stringify(permuted(JSON.parse(text)));
      expect(hashOf(text), name).toBe(golden);
      expect(hashOf(shuffled), name).toBe(golden);
      expect(hashOf(text.replaceAll('\n', '\r\n')), name).toBe(golden);
      expect(hashOf(`${BOM}${text}`), name).toBe(golden);
    }
  });

  it('LAY-L1a refuses a newer schema and never guesses it', () => {
    const parsed = parseLayoutText(read('invalid/schema-newer.json'));
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? [] : parsed.findings.map((f) => [f.code, f.path])).toEqual([['schema_newer', '/schema']]);
  });

  it('LAY-L1a gives the line and column of a syntax error and no text of the file', () => {
    const parsed = parseLayoutText(read('invalid/syntax.frozen.json'));
    expect(parsed.ok ? [] : parsed.findings).toMatchObject([{ code: 'layout_syntax', hint: { line: 4, column: 1 } }]);
    for (const text of ['', '{', 'secret-token', '[1] x', '{"a": }']) {
      const found = parseLayoutText(text);
      expect(found.ok ? [] : found.findings.map((f) => f.code), text).toEqual(['layout_syntax']);
      expect(JSON.stringify(found)).not.toContain('secret-token');
    }
  });

  it('LAY-L1a answers json_too_deep for a 2,000-deep config and a 100,000-deep array, without a throw', () => {
    const config = `${'{"a":'.repeat(2_000)}1${'}'.repeat(2_000)}`;
    const text = read('valid/panel-root.json').replace('"caw.health"', `"caw.health", "config": ${config}`);
    expect(codesOf(text)).toEqual(['json_too_deep']);
    expect(codesOf('['.repeat(100_000) + ']'.repeat(100_000))).toEqual(['json_too_deep']);
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i += 1) deep = [deep];
    const parsed = parseLayoutValue({ schema: 'caw.layout/1', deep });
    expect(parsed.ok ? [] : parsed.findings.map((f) => f.code)).toEqual(['json_too_deep']);
  });

  it('LAY-L1a refuses a text over the byte limit before reading it', () => {
    expect(codesOf(' '.repeat(LAYOUT_MAX_BYTES + 1))).toEqual(['layout_too_large']);
    expect(codesOf(String.fromCodePoint(0x20ac).repeat(LAYOUT_MAX_BYTES / 2))).toEqual(['layout_too_large']);
  });

  it('LAY-L1a lets no throw leave the module', () => {
    const hostile = Object.defineProperty({}, 'schema', {
      enumerable: true,
      get: () => {
        throw new RangeError('boom');
      },
    });
    const range = parseLayoutValue(hostile);
    expect(range.ok ? [] : range.findings.map((f) => f.code)).toEqual(['json_too_deep']);
    const other = parseLayoutValue(
      new Proxy(
        {},
        {
          ownKeys: () => {
            throw new Error('private detail');
          },
        },
      ),
    );
    expect(other.ok ? [] : other.findings.map((f) => f.code)).toEqual(['layout_schema']);
    expect(JSON.stringify(other)).not.toContain('private detail');
  });

  it('LAY-L1a returns a bounded list of findings', () => {
    const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${String(i)}`, 1]));
    const parsed = parseLayoutValue({ ...(JSON.parse(read('valid/panel-root.json')) as object), ...many });
    expect(parsed.ok ? 0 : parsed.findings.length).toBe(FINDINGS_MAX);
  });

  it('LAY-L1a has an empty migration chain for version 1', () => {
    expect(LAYOUT_MIGRATIONS).toEqual([]);
    const value = { schema: 'caw.layout/1' };
    expect(migrateLayout(value)).toEqual({ ok: true, value });
    for (const raw of [null, 7, [], {}, { schema: 4 }]) expect(migrateLayout(raw)).toEqual({ ok: true, value: raw });
    for (const [schema, code] of [
      ['caw.layout/10', 'schema_newer'],
      ['caw.layout/0', 'schema_unknown'],
      ['caw.layout/x', 'schema_unknown'],
      ['other', 'schema_unknown'],
    ]) {
      const result = migrateLayout({ schema });
      expect(result.ok ? undefined : result.finding.code, schema).toBe(code);
    }
  });

  it('LAY-L1a imports no Node built-in anywhere under shared/src/layout', () => {
    const here = new URL('./', import.meta.url);
    const sources = readdirSync(here).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    expect(sources.length).toBeGreaterThanOrEqual(16);
    for (const name of sources) {
      const specifiers = [...readFileSync(new URL(name, here), 'utf8').matchAll(/(?:from|import\()\s*'([^']+)'/g)];
      for (const [, specifier = ''] of specifiers) {
        expect(specifier.startsWith('node:') || builtinModules.includes(specifier), `${name}: ${specifier}`).toBe(
          false,
        );
      }
    }
  });
});
