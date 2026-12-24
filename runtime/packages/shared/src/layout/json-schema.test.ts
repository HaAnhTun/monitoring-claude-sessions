// The JSON Schemas for agents (ADR 0122): pure functions; the committed files are written by the generator.
import { describe, expect, it } from 'vitest';

import { LAYOUT_JSON_SCHEMAS, layoutJsonSchema, type LayoutJsonSchemaName } from './json-schema.ts';

const NAMES: LayoutJsonSchemaName[] = [
  'layout',
  'layout-ops',
  'finding',
  'proposal',
  'revision',
  'active',
  'settings',
  'render-report',
];

/** Every object of a JSON value, the value itself included. */
function objectsOf(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(objectsOf);
  if (typeof value !== 'object' || value === null) return [];
  return [value as Record<string, unknown>, ...Object.values(value).flatMap(objectsOf)];
}

describe('LAY-L1d: the JSON Schema functions', () => {
  it('lists the eight schemas with a file each', () => {
    expect(LAYOUT_JSON_SCHEMAS.map((entry) => entry.name)).toEqual(NAMES);
    for (const entry of LAYOUT_JSON_SCHEMAS) {
      expect(entry.file).toBe(`layout/${entry.name}.v1.schema.json`);
      expect(entry.title).not.toBe('');
      expect(entry.description).not.toBe('');
    }
  });

  it('gives a JSON value of draft 2020-12 for every name, the same each time', () => {
    for (const name of NAMES) {
      const schema = layoutJsonSchema(name);
      expect(schema['$schema'], name).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(JSON.parse(JSON.stringify(schema)), name).toEqual(schema);
      expect(layoutJsonSchema(name), name).toEqual(schema);
    }
  });

  it('turns the note marker into x- properties, and closes the object for every other key', () => {
    for (const name of NAMES) {
      const objects = objectsOf(layoutJsonSchema(name));
      expect(
        objects.filter((one) => 'x-caw-notes' in one),
        name,
      ).toEqual([]);
    }
    for (const name of ['layout', 'proposal', 'revision'] as const) {
      const open = objectsOf(layoutJsonSchema(name)).filter((one) => 'patternProperties' in one);
      // the document and its panel instances
      expect(open, name).toHaveLength(2);
      for (const object of open) {
        expect(object['patternProperties'], name).toEqual({ '^x-': {} });
        expect(object['additionalProperties'], name).toBe(false);
      }
    }
  });

  it('has no property that names a process, a session or a path (I2)', () => {
    for (const name of ['layout', 'layout-ops'] as const) {
      const keys = objectsOf(layoutJsonSchema(name)).flatMap((one) =>
        typeof one['properties'] === 'object' && one['properties'] !== null ? Object.keys(one['properties']) : [],
      );
      // the walk did see properties
      expect(keys, name).toContain(name === 'layout' ? 'panels' : 'ops');
      expect(
        keys.filter((key) => /^(cwd|argv|env|command|autostart|path|session.*)$/u.test(key)),
        name,
      ).toEqual([]);
    }
  });

  it('describes the input form of the document: defaults may be left out', () => {
    const schema = layoutJsonSchema('layout');
    const text = JSON.stringify(schema);
    expect(text).toContain('caw.layout/1');
    const document = objectsOf(schema).find((one) => {
      const properties = one['properties'];
      return typeof properties === 'object' && properties !== null && 'root' in properties;
    });
    expect(document?.['required']).toEqual(expect.arrayContaining(['schema', 'id', 'title', 'root', 'panels']));
    expect(document?.['required']).not.toContain('narrow');
  });

  it('refuses a name it does not know', () => {
    expect(() => layoutJsonSchema('mods' as LayoutJsonSchemaName)).toThrow(RangeError);
  });
});
