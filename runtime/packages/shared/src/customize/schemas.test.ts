import { describe, expect, it } from 'vitest';

import { SchemaDataSchema, SchemaListSchema } from './index.ts';
import { CUSTOMIZE_BUDGETS } from './budgets.ts';
import { utf8ByteLength } from './bytes.ts';
import { FINDING_CODE_NAMES } from './layout-port.ts';
import { registryPanels } from './registry-port.ts';
import { customizeSchema, didYouMean, listSchemas, schemaNames } from './schemas.ts';

describe('the schema registry', () => {
  it('has a schema for every name, one of each panel config among them', () => {
    expect(schemaNames()).toEqual([
      'layout',
      'ops',
      'proposal',
      'report',
      'findings',
      'panel',
      'manifest',
      ...registryPanels().map((panel) => `config:${panel.type}`),
    ]);
  });

  it.each(schemaNames())('%s is a JSON Schema under the budget', (name) => {
    const found = SchemaDataSchema.parse(customizeSchema(name));
    expect(found.schema['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(found.bytes).toBe(utf8ByteLength(JSON.stringify(found.schema)));
    expect(found.bytes).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.schema);
  });

  it('lists every name with its size', () => {
    const list = SchemaListSchema.parse(listSchemas());
    expect(list.names.map((entry) => entry.name)).toEqual(schemaNames());
    for (const entry of list.names) expect(entry.bytes).toBe(customizeSchema(entry.name)?.bytes);
  });

  it('prints every finding code', () => {
    const text = JSON.stringify(customizeSchema('findings')?.schema);
    for (const code of FINDING_CODE_NAMES) expect(text).toContain(`"${code}"`);
  });

  it('builds a config from the field descriptors of the type', () => {
    expect(customizeSchema('config:caw.terminal')?.schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        bind: { type: 'string', enum: ['selected', 'slot'], default: 'selected' },
        slot: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,15}$' },
      },
    });
    expect(customizeSchema('config:caw.tokens.usage')?.schema).toMatchObject({
      properties: { range: { enum: ['24h', '7d', '30d', 'all'] } },
    });
  });

  it('answers null for a name it has not, and the names that may be meant', () => {
    expect(customizeSchema('nope')).toBeNull();
    expect(customizeSchema('constructor')).toBeNull();
    expect(didYouMean('layot')).toEqual(['layout']);
    expect(didYouMean('zzzzzzzz')).toEqual([]);
  });
});
