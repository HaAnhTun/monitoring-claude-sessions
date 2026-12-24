// @vitest-environment node
// CAW-153: the jitless switch of zod works only when it runs before the first schema of the bundle is created. That rests on
// things no type checks: the first import of the entry, the package marking the module as having a side effect, and the chunk
// the build puts it in.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { SCHEMA_RUNTIME_CHUNK } from '../../vite.config.ts';

const WEB_SRC = resolve(import.meta.dirname, '..');
const SHARED_MANIFEST = resolve(import.meta.dirname, '../../../shared/package.json');

describe('the order of the jitless schema runtime', () => {
  it('is the first import of main.tsx', () => {
    const main = readFileSync(resolve(WEB_SRC, 'main.tsx'), 'utf8');
    const first = main.split('\n').find((line) => line.startsWith('import '));
    expect(first?.trim()).toBe("import '@mcs/shared/runtime';");
  });

  it('is exported by @mcs/shared and kept by the bundler (sideEffects lists it)', () => {
    const manifest: unknown = JSON.parse(readFileSync(SHARED_MANIFEST, 'utf8'));
    expect(manifest).toMatchObject({
      sideEffects: ['./src/schema-runtime.ts', './dist/schema-runtime.js'],
      exports: {
        './runtime': { '@mcs/source': './src/schema-runtime.ts', default: './dist/schema-runtime.js' },
      },
    });
  });

  it.each([
    ['/repo/node_modules/zod/v4/core/core.js', true],
    ['C:\\repo\\node_modules\\zod\\index.js', true],
    ['/repo/packages/shared/src/schema-runtime.ts', true],
    ['/repo/packages/shared/src/api/errors.ts', false],
    ['/repo/node_modules/zodiac/index.js', false],
  ])('shares one chunk between zod and the switch: %s is in it: %s', (id, inside) => {
    expect(SCHEMA_RUNTIME_CHUNK.test(id)).toBe(inside);
  });
});
