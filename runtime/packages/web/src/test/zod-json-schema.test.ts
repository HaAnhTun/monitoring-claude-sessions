// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build, type Rolldown } from 'vite';

import { zodWithoutJsonSchema } from '../../vite.config.ts';

// The web build leaves zod's JSON Schema generator out (CAW-195): zod's classic schemas import it statically, so it is in every
// bundle that declares a schema, and the browser never asks a schema for its JSON Schema. These tests build a small entry with the
// plugin of the web build and run the output.

const ENTRY = 'virtual:entry';
const ENTRY_CODE = `
  export { ErrorEnvelopeSchema } from '@mcs/shared';
`;
/** The `$schema` address of a generated document and a message of the generator's cycle check: both only in the generator. */
const GENERATOR_TEXT = ['https://json-schema.org/draft/2020-12/schema', 'Cycle detected'];

interface Schema {
  safeParse(value: unknown): { success: boolean };
  toJSONSchema(): unknown;
  readonly '~standard': {
    validate(value: unknown): unknown;
    jsonSchema: { input(options: { target: string }): unknown };
  };
}

async function buildEntry(
  plugins: ReturnType<typeof zodWithoutJsonSchema>[],
): Promise<{ code: string; warnings: string[] }> {
  const warnings: string[] = [];
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    root: fileURLToPath(new URL('../..', import.meta.url)),
    resolve: { conditions: ['@mcs/source', 'module', 'browser', 'production'] },
    plugins: [
      {
        name: 'test-entry',
        resolveId: (id) => (id === ENTRY ? `\0${ENTRY}` : null),
        load: (id) => (id === `\0${ENTRY}` ? ENTRY_CODE : null),
      },
      ...plugins,
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: ENTRY,
        preserveEntrySignatures: 'strict',
        onwarn: (warning) => warnings.push(warning.message),
      },
    },
  });
  // one output, not a list, without the lib mode of vite
  const { output } = built as Rolldown.RolldownOutput;
  const chunks = output.filter((item) => item.type === 'chunk');
  expect(chunks).toHaveLength(1);
  return { code: chunks[0]?.code ?? '', warnings };
}

describe('the web build without the JSON Schema generator of zod', () => {
  let code = '';
  let warnings: string[] = [];
  let schema: Schema;
  let folder = '';

  beforeAll(async () => {
    ({ code, warnings } = await buildEntry([zodWithoutJsonSchema()]));
    folder = mkdtempSync(join(tmpdir(), 'mcs-zod-stub-'));
    const file = join(folder, 'entry.mjs');
    writeFileSync(file, code);
    schema = ((await import(/* @vite-ignore */ pathToFileURL(file).href)) as { ErrorEnvelopeSchema: Schema })
      .ErrorEnvelopeSchema;
  }, 60_000);

  afterAll(() => {
    if (folder !== '') rmSync(folder, { recursive: true, force: true });
  });

  it('carries no text of the generator, which a build without the plugin does', async () => {
    const full = (await buildEntry([])).code;
    for (const text of GENERATOR_TEXT) {
      expect(full).toContain(text);
      expect(code).not.toContain(text);
    }
    expect(code.length).toBeLessThan(full.length);
  }, 60_000);

  it('gives the importers of the generator every name they ask for', () => {
    expect(warnings).toEqual([]);
  });

  it('validates as before', () => {
    const good = { error: { code: 'validation_failed', message: 'nothing here', requestId: 'r-0123456789ab' } };
    expect(schema.safeParse(good).success).toBe(true);
    expect(schema.safeParse({ error: 1 }).success).toBe(false);
    expect(() => schema['~standard'].validate(good)).not.toThrow();
  });

  it('refuses to make a JSON Schema with a message that says why', () => {
    expect(() => schema.toJSONSchema()).toThrow(/not part of the web build/);
    expect(() => schema['~standard'].jsonSchema.input({ target: 'draft-07' })).toThrow(/not part of the web build/);
  });

  it('fails a build in which it found nothing to replace', async () => {
    await expect(
      build({
        configFile: false,
        logLevel: 'silent',
        root: fileURLToPath(new URL('../..', import.meta.url)),
        plugins: [
          {
            name: 'test-entry',
            resolveId: (id) => (id === ENTRY ? `\0${ENTRY}` : null),
            load: (id) => (id === `\0${ENTRY}` ? 'export const nothing = 1;' : null),
          },
          zodWithoutJsonSchema(),
        ],
        build: { write: false, rolldownOptions: { input: ENTRY } },
      }),
    ).rejects.toThrow(/zod/);
  }, 60_000);
});
