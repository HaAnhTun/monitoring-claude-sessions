import { describe, expect, it } from 'vitest';

import {
  ClientIdSchema,
  HashPrefixSchema,
  LayoutHashSchema,
  LayoutIdSchema,
  PanelInstanceIdSchema,
  PanelTypeIdSchema,
  ProposalIdSchema,
  SlotIdSchema,
  matchHash,
  suggestInstanceId,
} from './ids.ts';

const DEVICE_NAMES = [
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 10 }, (_, i) => `com${String(i)}`),
  ...Array.from({ length: 10 }, (_, i) => `lpt${String(i)}`),
];

describe('layout ids', () => {
  it('LAY-L1a refuses every Windows reserved name as a layout id and says why', () => {
    for (const name of DEVICE_NAMES) {
      const result = LayoutIdSchema.safeParse(name);
      expect(result.success, name).toBe(false);
      expect(result.error?.issues[0]?.message, name).toBe('reserved');
    }
    expect(LayoutIdSchema.safeParse('con-1').success).toBe(true);
    expect(LayoutIdSchema.safeParse('console').success).toBe(true);
  });

  it('LAY-L1a bounds the shape of each id', () => {
    const cases: readonly [{ safeParse(v: unknown): { success: boolean } }, string[], string[]][] = [
      [LayoutIdSchema, ['a', 'four-agents', `a${'b'.repeat(39)}`], ['', '1a', 'A', 'a_b', `a${'b'.repeat(40)}`]],
      [PanelInstanceIdSchema, ['term-a', `a${'b'.repeat(31)}`], ['', '-a', 'a b', `a${'b'.repeat(32)}`]],
      [PanelTypeIdSchema, ['caw.terminal', 'caw.tokens.usage'], ['terminal', 'caw.', 'caw.a.b.c', 'Caw.x', 'c.x']],
      [SlotIdSchema, ['a', 'slot-1'], ['1', 'a'.repeat(17)]],
      [ProposalIdSchema, ['p-7c1e9a04'], ['p-7c1e9a0', 'q-7c1e9a04', 'p-7C1E9A04']],
      [ClientIdSchema, ['c-3b9f', `c-${'0'.repeat(16)}`], ['c-3b9', `c-${'0'.repeat(17)}`]],
      [LayoutHashSchema, [`sha256:${'a'.repeat(64)}`], [`sha256:${'a'.repeat(63)}`, `sha1:${'a'.repeat(64)}`]],
      [HashPrefixSchema, [`sha256:${'a'.repeat(12)}`], [`sha256:${'a'.repeat(11)}`, 'a'.repeat(12)]],
    ];
    for (const [schema, good, bad] of cases) {
      for (const value of good) expect(schema.safeParse(value).success, value).toBe(true);
      for (const value of bad) expect(schema.safeParse(value).success, value).toBe(false);
    }
  });

  it('LAY-L1a matches a hash by a prefix of 12 to 64 digits only', () => {
    const full = `sha256:${'0123456789abcdef'.repeat(4)}`;
    expect(matchHash(full, full)).toBe(true);
    expect(matchHash(full, full.slice(0, 'sha256:'.length + 12))).toBe(true);
    expect(matchHash(full, full.slice(0, 'sha256:'.length + 11))).toBe(false);
    expect(matchHash(full, `sha256:${'f'.repeat(12)}`)).toBe(false);
    expect(matchHash(full, '')).toBe(false);
  });

  it('LAY-L1a suggests a free instance id from the type', () => {
    expect(suggestInstanceId('caw.terminal', [])).toBe('terminal');
    expect(suggestInstanceId('caw.tokens.usage', [])).toBe('tokens');
    expect(suggestInstanceId('caw.git', ['git', 'git-2'])).toBe('git-3');
    expect(suggestInstanceId('not a type', ['panel'])).toBe('panel-2');
    const long = `caw.${'a'.repeat(32)}`;
    const second = suggestInstanceId(long, ['a'.repeat(32)]);
    expect(second).toBe(`${'a'.repeat(30)}-2`);
    expect(PanelInstanceIdSchema.safeParse(second).success).toBe(true);
  });
});
