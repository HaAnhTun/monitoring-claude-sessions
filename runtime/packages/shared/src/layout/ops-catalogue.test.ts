import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { LAYOUT_OP_NAMES, LayoutOpSchema } from './ops.ts';
import { OP_CATALOGUE } from './ops-catalogue.ts';

describe('op catalogue', () => {
  it('LAY-L1b has one entry per op, in order, with an example of that op', () => {
    expect(OP_CATALOGUE.map((entry) => entry.op)).toEqual([...LAYOUT_OP_NAMES]);
    for (const entry of OP_CATALOGUE) {
      expect(entry.example.op).toBe(entry.op);
      expect(LayoutOpSchema.parse(entry.example)).toEqual(entry.example);
      expect(entry.meaning).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it('LAY-L1b lists exactly the fields of each schema, optional ones with a question mark', () => {
    for (const option of LayoutOpSchema.options) {
      const name = option.shape.op.value;
      const fields = Object.entries(option.shape as Record<string, z.ZodType>)
        .filter(([key]) => key !== 'op')
        .map(([key, field]) => (field.safeParse(undefined).success ? `${key}?` : key));
      expect(OP_CATALOGUE.find((entry) => entry.op === name)?.fields, name).toEqual(fields);
    }
  });
});
