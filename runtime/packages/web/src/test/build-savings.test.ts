// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { routes } from '@mcs/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build, type Plugin, type Rolldown } from 'vite';

import { routesWithoutDocs, zodWithoutMessages } from '../../vite.config.ts';

// Two things the web build leaves out for the All JS budget (ADR 0101): zod's English messages and what only the server and the
// generators read of the route registry. These tests build a small entry with the plugins of the web build and run the output.

const ENTRY = 'virtual:entry';
/** The entry's zod is the one of `@mcs/shared`, which declares it and brings it into the web build. */
const SHARED_INDEX = fileURLToPath(new URL('../../../shared/src/index.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

async function buildEntry(code: string, plugins: Plugin[]): Promise<string> {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    root: ROOT,
    resolve: { conditions: ['@mcs/source', 'module', 'browser', 'production'] },
    plugins: [
      {
        name: 'test-entry',
        async resolveId(id, importer) {
          if (id === ENTRY) return `\0${ENTRY}`;
          if (id !== 'zod' || importer !== `\0${ENTRY}`) return null;
          return this.resolve(id, SHARED_INDEX, { skipSelf: true });
        },
        load: (id) => (id === `\0${ENTRY}` ? code : null),
      },
      ...plugins,
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: { input: ENTRY, preserveEntrySignatures: 'strict' },
    },
  });
  const { output } = built as Rolldown.RolldownOutput;
  return output.map((item) => (item.type === 'chunk' ? item.code : '')).join('');
}

interface Route {
  method: string;
  path: string;
  access: string;
  successStatus: number;
  contentType: string | null;
  maxBodyBytes: number;
  summary: string;
  errors: readonly string[];
}

describe('the web build without what it never reads', () => {
  let folder = '';
  let built: Record<string, Route> = {};
  let code = '';
  let issue = '';

  beforeAll(async () => {
    code = await buildEntry(
      [
        "export { routes } from '@mcs/shared';",
        "import { z } from 'zod';",
        // zod keeps its configuration on `globalThis`, where the zod of this test file has set its own messages already
        'z.config({ localeError: undefined });',
        "export const issue = z.string().safeParse(1).error?.issues[0]?.message ?? '';",
      ].join('\n'),
      [zodWithoutMessages(), routesWithoutDocs()],
    );
    folder = mkdtempSync(join(tmpdir(), 'mcs-build-savings-'));
    const file = join(folder, 'entry.mjs');
    writeFileSync(file, code);
    const entry = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
      routes: Record<string, Route>;
      issue: string;
    };
    ({ routes: built, issue } = entry);
  }, 60_000);

  afterAll(() => {
    if (folder !== '') rmSync(folder, { recursive: true, force: true });
  });

  it('keeps every route with what a browser needs of it', () => {
    const facts = (route: Route) => [
      route.method,
      route.path,
      route.access,
      route.successStatus,
      route.contentType,
      route.maxBodyBytes,
    ];
    expect(Object.keys(built)).toEqual(Object.keys(routes));
    for (const [id, route] of Object.entries(routes as Record<string, Route>)) {
      expect(facts(built[id]!)).toEqual(facts(route));
    }
  });

  it('carries no summary and no error list of a route', () => {
    for (const route of Object.values(built)) {
      expect(route.summary).toBe('');
      expect(route.errors).toEqual([]);
    }
    for (const route of Object.values(routes as Record<string, Route>)) {
      expect(code).not.toContain(route.summary);
    }
  });

  it("answers an issue of zod without zod's English messages", () => {
    expect(issue).toBe('Invalid input');
    expect(code).not.toContain('Too big: expected');
  });

  it('fails a build in which it found nothing to leave out', async () => {
    for (const plugin of [zodWithoutMessages(), routesWithoutDocs()]) {
      await expect(buildEntry('export const nothing = 1;', [plugin])).rejects.toThrow(/not found/);
    }
  }, 60_000);
});
