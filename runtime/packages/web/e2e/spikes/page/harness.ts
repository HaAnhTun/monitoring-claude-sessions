// The Node side of the layout spikes (not a test, not product code). It builds the scratch pages from the `.txt` templates of
// this folder into a scratch folder outside the repository, builds throw-away variants of the real web app, serves either of them
// on the origin of a test instance under the real Content Security Policy of that instance, and writes what was measured.
//
// `packages/web` depends on a pinned version of the splitter library (ADR 0125), but the spikes still resolve it from
// LAYOUT_SPIKE_DIR, so a candidate version can be measured. The person who runs a spike installs it once in a scratch folder
// and names that folder in LAYOUT_SPIKE_DIR:
//   npm install react-resizable-panels@<x.y.z> --ignore-scripts --legacy-peer-deps --save-exact     (run inside the folder)
// Only the templates and the code this module generates import that copy, so `check:deps`, lint and typecheck never see it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';
import react from '@vitejs/plugin-react';
import { build, defaultClientConditions, type InlineConfig, type Plugin } from 'vite';

import { checkBudget } from '../../../scripts/check-bundle-budget.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, '..', '..', '..');
const RUNTIME_ROOT = path.resolve(WEB_ROOT, '..', '..');
const REPO_ROOT = path.resolve(RUNTIME_ROOT, '..');
const NODE_MODULES = path.join(RUNTIME_ROOT, 'node_modules');
const LIBRARY = 'react-resizable-panels';

/** The URL prefix of a scratch page on the origin of the instance. */
export const SPIKE_PREFIX = '/__spike__/';

const slashed = (file: string): string => file.replaceAll('\\', '/');

export interface Scratch {
  readonly dir: string;
  readonly library: {
    readonly name: string;
    readonly version: string;
    readonly license: string;
    readonly entry: string;
  };
}

/** The scratch folder of the run. It must be named, lie outside the repository and hold the library. */
export function scratch(): Scratch {
  const named = process.env['LAYOUT_SPIKE_DIR'];
  if (named === undefined || !path.isAbsolute(named)) {
    throw new Error('set LAYOUT_SPIKE_DIR to an absolute scratch folder outside the repository (see page/harness.ts)');
  }
  mkdirSync(named, { recursive: true });
  const dir = realpathSync(named);
  const inside = path.relative(realpathSync(REPO_ROOT), dir);
  if (inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside))) {
    throw new Error('LAYOUT_SPIKE_DIR must be outside the repository');
  }
  const libraryDir = path.join(dir, 'node_modules', LIBRARY);
  if (!existsSync(path.join(libraryDir, 'package.json'))) {
    throw new Error(`${LIBRARY} is not installed in LAYOUT_SPIKE_DIR (see page/harness.ts)`);
  }
  const manifest = JSON.parse(readFileSync(path.join(libraryDir, 'package.json'), 'utf8')) as {
    version: string;
    license: string;
    module: string;
  };
  return {
    dir,
    library: {
      name: LIBRARY,
      version: manifest.version,
      license: manifest.license,
      entry: slashed(path.join(libraryDir, manifest.module)),
    },
  };
}

/** A template of this folder, with its `__NAME__` places filled. */
export function template(name: string, places: Readonly<Record<string, string>> = {}): string {
  let text = readFileSync(path.join(HERE, name), 'utf8');
  for (const [place, value] of Object.entries(places)) text = text.replaceAll(`__${place}__`, value);
  return text;
}

export interface PageBuild {
  /** The name of the output folder. */
  readonly name: string;
  /** The template that becomes `entry.tsx`. */
  readonly entry: string;
  /** Import `z.config({ jitless: true })` before everything else. */
  readonly jitless: boolean;
  /** A development build: React StrictMode runs every effect twice only there. */
  readonly development?: boolean;
}

async function buildWithNodeEnv(config: InlineConfig, development: boolean): Promise<void> {
  const before = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = development ? 'development' : 'production';
  try {
    await build({ ...config, mode: development ? 'development' : 'production' });
  } finally {
    if (before === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = before;
  }
}

/** Builds one scratch page and returns the folder of the result. */
export async function buildPage(where: Scratch, spec: PageBuild): Promise<string> {
  const source = path.join(where.dir, 'pages', spec.name);
  const outDir = path.join(where.dir, 'out', spec.name);
  mkdirSync(source, { recursive: true });
  const places = {
    PRELUDE: spec.jitless ? "import './jitless';" : '',
    WEB_SRC: slashed(path.join(WEB_ROOT, 'src')),
  };
  writeFileSync(path.join(source, 'index.html'), template('page.html.txt'));
  writeFileSync(path.join(source, 'entry.tsx'), template(spec.entry, places));
  writeFileSync(path.join(source, 'jitless.ts'), template('jitless.ts.txt'));
  copyFileSync(path.join(HERE, 'page.css.txt'), path.join(source, 'page.css'));
  await buildWithNodeEnv(
    {
      configFile: false,
      root: source,
      base: SPIKE_PREFIX,
      logLevel: 'error',
      plugins: [react()],
      resolve: {
        conditions: ['@mcs/source', ...defaultClientConditions],
        alias: [
          { find: /^react-resizable-panels$/, replacement: where.library.entry },
          { find: /^(react|react-dom|zod)(\/.*)?$/, replacement: `${slashed(NODE_MODULES)}/$1$2` },
        ],
      },
      define: { 'import.meta.env.VITE_BUILD_ID': '"spike"' },
      build: {
        outDir,
        emptyOutDir: true,
        sourcemap: false,
        minify: spec.development !== true,
        modulePreload: { polyfill: false },
        target: 'es2022',
      },
    },
    spec.development === true,
  );
  return outDir;
}

export interface AppVariant {
  readonly name: string;
  /** `z.config({ jitless: true })` as the first import of `main.tsx`. */
  readonly jitless?: boolean;
  /** `Group`, `Panel` and `Separator` behind a lazy import of the entry, as a lazy Layout chunk would be. */
  readonly layoutChunk?: boolean;
  /** The layout routes in the route registry: with the full document schema, or with the typed wire document. */
  readonly routes?: 'full' | 'wire';
}

const VIRTUAL_JITLESS = 'virtual:spike-jitless';
const VIRTUAL_LAYOUT = 'virtual:spike-layout';
const ROUTES_MARK = 'export const routes = {';

function variantPlugin(where: Scratch, variant: AppVariant, applied: Set<string>): Plugin {
  return {
    name: 'caw-layout-spike',
    enforce: 'pre',
    resolveId(id) {
      if (id === VIRTUAL_JITLESS || id === VIRTUAL_LAYOUT) return `\0${id}`;
      return null;
    },
    load(id) {
      if (id === `\0${VIRTUAL_JITLESS}`) return template('jitless.ts.txt');
      if (id === `\0${VIRTUAL_LAYOUT}`) return `export { Group, Panel, Separator } from '${where.library.entry}';`;
      return null;
    },
    transform(code, id) {
      const file = slashed(id);
      if (file.endsWith('/packages/web/src/main.tsx')) {
        let next = code;
        if (variant.jitless === true) {
          next = `import '${VIRTUAL_JITLESS}';\n${next}`;
          applied.add('jitless');
        }
        if (variant.layoutChunk === true) {
          next = `${next}\nObject.assign(globalThis, { __spikeLayout: () => import('${VIRTUAL_LAYOUT}') });\n`;
          applied.add('layoutChunk');
        }
        return { code: next, map: null };
      }
      if (variant.routes !== undefined && file.endsWith('/packages/shared/src/api/routes.ts')) {
        if (!code.includes(ROUTES_MARK)) throw new Error('the route registry no longer starts as the spike expects');
        const full = variant.routes === 'full';
        const draft = template('layout-routes.ts.txt', {
          DOCUMENT: full ? 'SpikeLayoutDocumentSchema' : 'SpikeLayoutWireSchema',
        });
        // the wire variant does not define the document schema: an unused top-level schema would still be shipped
        const block = full ? draft : draft.replace(/\/\/ @full-begin[\s\S]*?\/\/ @full-end\n/, '');
        applied.add('routes');
        return { code: code.replace(ROUTES_MARK, `${block}\n${ROUTES_MARK}\n  ...SPIKE_LAYOUT_ROUTES,`), map: null };
      }
      return null;
    },
  };
}

export interface BudgetRow {
  readonly name: string;
  readonly size: number;
  readonly limit: number;
  readonly ok: boolean;
}

export interface AppBuild {
  readonly dist: string;
  readonly rows: readonly BudgetRow[];
  readonly problems: readonly string[];
}

/** Builds a throw-away variant of the real web app into the scratch folder and measures it with the bundle budget script. */
export async function buildApp(where: Scratch, variant: AppVariant): Promise<AppBuild> {
  const dist = path.join(where.dir, 'out', `app-${variant.name}`);
  const applied = new Set<string>();
  await buildWithNodeEnv(
    {
      configFile: false,
      root: WEB_ROOT,
      base: '/',
      logLevel: 'error',
      plugins: [variantPlugin(where, variant, applied), react()],
      resolve: {
        conditions: ['@mcs/source', ...defaultClientConditions],
        alias: [{ find: /^(react|react-dom)(\/.*)?$/, replacement: `${slashed(NODE_MODULES)}/$1$2` }],
      },
      define: { 'import.meta.env.VITE_BUILD_ID': '"dev"' },
      build: {
        outDir: dist,
        assetsDir: 'assets',
        emptyOutDir: true,
        sourcemap: false,
        manifest: true,
        modulePreload: { polyfill: false },
        target: 'es2022',
        cssCodeSplit: true,
      },
    },
    false,
  );
  const wanted = [
    ...(variant.jitless === true ? ['jitless'] : []),
    ...(variant.layoutChunk === true ? ['layoutChunk'] : []),
    ...(variant.routes === undefined ? [] : ['routes']),
  ];
  for (const change of wanted) {
    if (!applied.has(change)) throw new Error(`the variant ${variant.name} did not apply its change: ${change}`);
  }
  const budget = checkBudget(dist);
  return { dist, rows: budget.rows, problems: budget.problems };
}

export interface RealPolicy {
  readonly header: string;
  readonly nonce: string;
}

/** The Content-Security-Policy header the running instance sends with its HTML (the real `htmlCsp`). */
export async function realPolicy(origin: string): Promise<RealPolicy> {
  const response = await fetch(`${origin}/`);
  await response.arrayBuffer();
  const header = response.headers.get('content-security-policy') ?? '';
  const nonce = /'nonce-([^']+)'/.exec(header)?.[1] ?? '';
  if (header === '' || nonce === '') throw new Error('the instance sent no policy with a style nonce');
  return { header, nonce };
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

/**
 * Answers the requests of `page` for `prefix` of `origin` with the files of `dist`, the HTML under the real policy. `/api/` is
 * never touched: it goes to the instance. A path without a file under the prefix answers with the HTML (a client route).
 */
export async function serve(
  page: Page,
  origin: string,
  dist: string,
  prefix: string,
  policy: RealPolicy,
): Promise<void> {
  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith(prefix) && !url.pathname.startsWith('/api/'),
    async (route) => {
      const relative = new URL(route.request().url()).pathname.slice(prefix.length);
      const named = path.join(dist, ...relative.split('/'));
      const file = relative !== '' && existsSync(named) ? named : path.join(dist, 'index.html');
      const extension = path.extname(file);
      const headers: Record<string, string> = {
        'content-type': CONTENT_TYPES[extension] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      };
      if (extension !== '.html') {
        await route.fulfill({ status: 200, headers, body: readFileSync(file) });
        return;
      }
      headers['content-security-policy'] = policy.header;
      const html = readFileSync(file, 'utf8').replaceAll('__CSP_NONCE__', policy.nonce);
      await route.fulfill({ status: 200, headers, body: html });
    },
  );
}

/** Keeps every `securitypolicyviolation` of the document in `window.__violations`; add it before the page loads. */
export const COLLECT_VIOLATIONS = `window.__violations = [];
document.addEventListener('securitypolicyviolation', (event) => {
  const source = (event.sourceFile || '').split('/').pop();
  window.__violations.push(event.violatedDirective + ' ' + event.blockedURI + (source ? ' from ' + source : ''));
});`;

/** Sets the global configuration of zod before any module runs, as a classic script loaded first would. */
export const JITLESS_BEFORE_MODULES = 'globalThis.__zod_globalConfig = { jitless: true };';

/** Writes what was measured to `<scratch>/results/<name>.json` and prints it. */
export function record(where: Scratch, name: string, data: unknown): void {
  const folder = path.join(where.dir, 'results');
  mkdirSync(folder, { recursive: true });
  const text = JSON.stringify(data, null, 2);
  writeFileSync(path.join(folder, `${name}.json`), `${text}\n`);
  process.stdout.write(`SPIKE ${name} ${JSON.stringify(data)}\n`);
}
