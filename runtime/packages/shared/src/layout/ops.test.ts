import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { MAX_OPS_PER_BATCH } from './limits.ts';
import { LAYOUT_OP_NAMES, LayoutOpSchema, LayoutOpsRequestSchema, parseOpsRequest } from './ops.ts';

const hide = { op: 'hide', panel: 'tokens' };
const problems = (value: unknown): [string, string][] => {
  const result = parseOpsRequest(value);
  return result.ok ? [] : result.findings.map((f) => [f.code, f.path]);
};

describe('the ops request', () => {
  it('LAY-L1b has the seven ops', () => {
    expect(LAYOUT_OP_NAMES).toEqual(['add', 'remove', 'move', 'resize', 'hide', 'show', 'set']);
  });

  it('LAY-L1b accepts a batch with an optional base hash', () => {
    const request = { baseHash: `sha256:${'a'.repeat(12)}`, ops: [hide, { op: 'show', panel: 'tokens' }] };
    expect(parseOpsRequest(request)).toEqual({ ok: true, request });
    expect(parseOpsRequest({ ops: [hide] }).ok).toBe(true);
  });

  it('LAY-L1b refuses an empty and an oversized batch, and unknown keys', () => {
    expect(problems({ ops: [] })).toEqual([['op_invalid', '/ops']]);
    expect(problems({ ops: Array.from({ length: MAX_OPS_PER_BATCH + 1 }, () => hide) })).toEqual([
      ['op_invalid', '/ops'],
    ]);
    expect(problems({ ops: [hide], actor: 'cli' })).toEqual([['field_unknown', '/actor']]);
    expect(problems({ ops: [{ ...hide, session: 'x' }] })).toEqual([['field_unknown', '/ops/0/session']]);
    expect(problems({ baseHash: 'sha256:12', ops: [hide] })).toEqual([['op_invalid', '/baseHash']]);
  });

  it('LAY-L1b gives the path of each failing op', () => {
    expect(problems({ ops: [hide, { op: 'resize', panel: 'tokens', size: { px: 10 } }] })).toEqual([
      ['size_invalid', '/ops/1/size'],
    ]);
    expect(problems({ ops: [{ op: 'resize', panel: 'tokens', size: { weight: 1 }, min: { px: 1 } }] })).toEqual([
      ['size_invalid', '/ops/0/min'],
    ]);
    expect(problems({ ops: [{ op: 'add', use: 'Bad', side: 'left' }] })).toEqual([['op_invalid', '/ops/0/use']]);
    expect(problems({ ops: [{ op: 'set', panel: 'a', title: `x${String.fromCodePoint(0x202e)}` }] })).toEqual([
      ['op_invalid', '/ops/0/title'],
    ]);
  });

  it('LAY-L1b goes through the JSON shape guard before the schema', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i += 1) deep = [deep];
    expect(problems({ ops: [{ op: 'set', panel: 'a', config: { deep } }] })).toEqual([['json_too_deep', '']]);
    const polluted: unknown = JSON.parse('{"ops":[{"op":"set","panel":"a","config":{"__proto__":{}}}]}');
    expect(problems(polluted)).toEqual([['field_unknown', '/ops/0/config/__proto__']]);
    const many = { ops: [{ op: 'set', panel: 'a', config: { list: Array.from({ length: 5_000 }, () => 0) } }] };
    expect(problems(many)).toEqual([['json_too_deep', '']]);
  });

  it('LAY-L1b never throws for a value that is no request', () => {
    for (const value of [null, undefined, 3, 'ops', [hide], { ops: 'hide' }]) {
      expect(problems(value).length).toBeGreaterThan(0);
    }
  });

  it('LAY-L1b has a JSON Schema with named definitions', () => {
    const schema = JSON.stringify(z.toJSONSchema(LayoutOpsRequestSchema, { target: 'draft-2020-12', io: 'input' }));
    expect(schema).toContain('"LayoutOp"');
    for (const name of LAYOUT_OP_NAMES) expect(schema).toContain(`"const":"${name}"`);
    expect(schema).not.toMatch(/"(cwd|argv|env|command|autostart|session[A-Za-z]*)":/);
    expect(LayoutOpSchema.safeParse(hide).success).toBe(true);
  });
});
