// Web build and dev server (04-ui.md section 12.2, ADR 0039). The `resolve.conditions` line lets dev, test and build read the
// workspace TypeScript sources without a prior `tsc -b` (ADR 0040); the API default never points at the owner's live monitor.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, loadEnv, type Plugin } from 'vite';

/**
 * Runs the bundle budget (scripts/check-bundle-budget.mjs) after every production build, so `npm run build -w @mcs/web`
 * fails over budget even though the package.json `build` script is `vite build` only (change request CR-WP-44-1).
 */
function bundleBudget(): Plugin {
  const script = fileURLToPath(new URL('./scripts/check-bundle-budget.mjs', import.meta.url));
  return {
    name: 'mcs-bundle-budget',
    apply: 'build',
    closeBundle: {
      order: 'post',
      handler() {
        const result = spawnSync(process.execPath, [script], { stdio: 'inherit', cwd: process.cwd() });
        if (result.status !== 0) throw new Error('Bundle budget check failed (see the table above).');
      },
    },
  };
}

const GENERATOR_MODULE = /[\\/]zod[\\/]v4[\\/]core[\\/](to-json-schema|json-schema-processors)\.js$/;
const GENERATOR_MODULES = 2;

/**
 * The id of a stub is this plus the module's name. It holds no path of the checkout (the build has to be the same from any
 * folder) and still reads as a module of zod, so the stub lands in the same chunk as the rest of zod.
 */
const STUB_PREFIX = '\0mcs-stub/node_modules/zod/';

// zod's classic schemas call these two when `toJSONSchema` or `~standard` of a schema is read: they still give back a function.
const FACTORIES = new Set(['createToJSONSchemaMethod', 'createStandardJSONSchemaMethod']);

// Not generator code, although it lives in one of the two modules: zod's classic schemas call it for their public `minLength`,
// `maxLength`, `format`, `minValue`, `maxValue`, `isInt`, `minDate` and `maxDate`. The stub passes the real one on.
const KEPT = new Set(['aggregateChecks']);
/** Marks the import of a real module from its own stub: it no longer ends in `.js`, so `resolveId` below leaves it alone. */
const REAL_QUERY = '?mcs-real';

async function stubOf(file: string): Promise<string> {
  const real: unknown = await import(/* @vite-ignore */ pathToFileURL(file).href);
  const names = typeof real === 'object' && real !== null ? Object.keys(real) : [];
  return [
    "const notShipped = () => { throw new Error('JSON Schema generation is not part of the web build'); };",
    ...names.map((name) =>
      KEPT.has(name)
        ? `export { ${name} } from ${JSON.stringify(file + REAL_QUERY)};`
        : `export const ${name} = ${FACTORIES.has(name) ? '() => ' : ''}notShipped;`,
    ),
  ].join('\n');
}

/**
 * Leaves zod's JSON Schema generator out of the web build (CAW-195; All JS budget, ADR 0101). zod's classic schemas import the
 * generator statically, so every bundle that declares a schema carries it, about 5.5 kB gzip here. The browser validates answers
 * and never asks a schema for its JSON Schema (`schemas/**` is generated in Node, from the unchanged zod), so the two generator
 * modules are replaced by stubs with the same export names, taken from the real modules. All of them throw when used, except
 * those in `KEPT`, which the bundler takes from the real module without the rest of it. Build only: tests and the dev server
 * keep the real modules.
 */
export function zodWithoutJsonSchema(): Plugin {
  /** Module name to the file of the real module. */
  const replaced = new Map<string, string>();
  return {
    name: 'mcs-zod-without-json-schema',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      replaced.clear();
    },
    async resolveId(source, importer, options) {
      if (!/(to-json-schema|json-schema-processors)\.js$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const name = resolved === null ? undefined : GENERATOR_MODULE.exec(resolved.id)?.[1];
      if (resolved === null || name === undefined) return null;
      replaced.set(name, resolved.id);
      return `${STUB_PREFIX}${name}`;
    },
    load(id) {
      const file = id.startsWith(STUB_PREFIX) ? replaced.get(id.slice(STUB_PREFIX.length)) : undefined;
      return file === undefined ? null : stubOf(file);
    },
    // A new zod that moves the generator would bring it back without a word: stop the build instead.
    buildEnd(error) {
      if (error === undefined && replaced.size !== GENERATOR_MODULES) {
        this.error(
          `zod's JSON Schema modules were not found (${String(replaced.size)} of ${String(GENERATOR_MODULES)})`,
        );
      }
    },
  };
}

/**
 * The modules of one chunk: zod and the module that makes it jitless (`@mcs/shared/runtime`, CAW-153). A chunk that declares a
 * schema imports zod from it, so the switch runs first however the bundler splits the rest. The import order of main.tsx alone
 * does not say that: a chunk that the entry imports is evaluated before the body of the entry chunk.
 */
export const SCHEMA_RUNTIME_CHUNK = /[\\/](node_modules[\\/]zod|shared[\\/]src[\\/]schema-runtime)[\\/.]/;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'MCS_');
  // Server started by `npm run dev` (05 3.1, port range 18760-18769). Never 8765: that is the owner's live legacy monitor.
  const api = env['MCS_DEV_API'] ?? 'http://127.0.0.1:18765';
  return {
    plugins: [react(), zodWithoutJsonSchema(), bundleBudget()],
    base: '/',
    // Workspace packages resolve to their TypeScript sources: no prior `tsc -b` for dev or build (05 2.8, ADR 0040).
    resolve: { conditions: ['@mcs/source', ...defaultClientConditions] },
    // The same for suites that run in the node environment (`// @vitest-environment node`): Vitest resolves those through the SSR
    // conditions. Only the custom condition, as in the root vitest.config.ts (an `import` flag would reach the node workers).
    ssr: { resolve: { conditions: ['@mcs/source'] } },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      emptyOutDir: true,
      sourcemap: false,
      manifest: true,
      // No inline polyfill: Chrome, Edge and Firefox support modulepreload.
      modulePreload: { polyfill: false },
      target: 'es2022',
      cssCodeSplit: true,
      reportCompressedSize: true,
      // One chunk for zod and its jitless switch: see `SCHEMA_RUNTIME_CHUNK` above.
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [{ name: 'schema-runtime', test: SCHEMA_RUNTIME_CHUNK }],
          },
        },
      },
    },
    define: { 'import.meta.env.VITE_BUILD_ID': JSON.stringify(env['MCS_BUILD_ID'] ?? 'dev') },
    server: {
      host: '127.0.0.1',
      port: Number(env['MCS_WEB_DEV_PORT'] ?? '18766'),
      strictPort: true,
      proxy: {
        '/api': {
          target: api,
          // Host must match the server's guard (03 5.2 step 2).
          changeOrigin: true,
          // The terminal socket (`/api/v3/terminal/sessions/:name/socket`, ADR 0087) is a WebSocket upgrade under /api.
          ws: true,
          configure: (proxy) => {
            // Origin guard (03 5.2 step 3): present the target origin, as a same-origin browser would.
            proxy.on('proxyReq', (req) => {
              if (req.getHeader('origin') !== undefined) req.setHeader('origin', api);
            });
            // The same for the upgrade request: the server compares the Origin of a handshake with its own (ADR 0087), and the
            // browser's is the dev server's. A handshake without an Origin (not a browser) is left as it is.
            proxy.on('proxyReqWs', (req) => {
              if (req.getHeader('origin') !== undefined) req.setHeader('origin', api);
            });
          },
        },
      },
    },
    preview: { host: '127.0.0.1', port: Number(env['MCS_WEB_PREVIEW_PORT'] ?? '18767'), strictPort: true },
  };
});
