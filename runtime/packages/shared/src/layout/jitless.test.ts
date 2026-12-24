// The web page runs zod without `new Function` (its CSP forbids it). zod reads the switch when a schema is created, so this
// file sets it before the layout modules are imported; it runs in its own worker and leaves the other test files alone.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const V1 = new URL('../../test/fixtures/layout/v1/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, V1), 'utf8');

describe('layout parsing under jitless', () => {
  it('LAY-L1a gives the same hashes and the same finding codes', async () => {
    z.config({ jitless: true });
    const { layoutHashInput } = await import('./canonical.ts');
    const { parseLayoutText } = await import('./parse.ts');
    const { checkStructure } = await import('./structure.ts');
    expect(z.config().jitless).toBe(true);

    const hashes = JSON.parse(read('hashes.json')) as Record<string, string>;
    for (const name of readdirSync(new URL('valid/', V1))) {
      const parsed = parseLayoutText(read(`valid/${name}`));
      expect(parsed.ok, name).toBe(true);
      if (!parsed.ok) continue;
      const hex = createHash('sha256').update(layoutHashInput(parsed.doc), 'utf8').digest('hex');
      expect(`sha256:${hex}`, name).toBe(hashes[name]);
    }
    const expected = JSON.parse(read('invalid/expected.json')) as Record<string, string[]>;
    for (const [name, codes] of Object.entries(expected)) {
      const parsed = parseLayoutText(read(`invalid/${name}`));
      const findings = parsed.ok ? checkStructure(parsed.doc) : parsed.findings;
      expect([...new Set(findings.map((f) => f.code))].sort(), name).toEqual(codes);
    }
  });
});
