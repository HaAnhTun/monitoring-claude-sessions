// The bundle budget of the web build (design 04 section 7.1, ADR 0097; ADR 0039 for the first three rows; ADR 0135 for the GPU row;
// ADR 0101 for the initial JS; ADR 0125 for the layout row) on a throw-away `dist` with a manifest: every row, the terminal chunk
// and the layout chunk computed from the manifest graph, the optional GPU chunk partitioned out of the terminal by manifest key,
// and the ways xterm.js, its WebGL renderer and the splitter library could end up in a chunk that must not hold them. The script
// is the one `vite build` runs after every production build.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

const RUNTIME = join(import.meta.dirname, '..', '..');
const SCRIPT = join(RUNTIME, 'packages', 'web', 'scripts', 'check-bundle-budget.mjs');
const KB = 1000;

interface Row {
  name: string;
  size: number;
  limit: number;
  ok: boolean;
  note?: string;
}
interface Result {
  exitCode: number;
  rows: Row[];
  problems: string[];
}
interface Chunk {
  file: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
}
interface BudgetModule {
  LIMITS: {
    initialJs: number;
    allJs: number;
    terminalJs: number;
    terminalGpuJs: number;
    layoutJs: number;
    css: number;
  };
  TERMINAL_ENTRIES: string[];
  LAYOUT_ENTRIES: string[];
  SPLITTER_MARKER: string;
  XTERM_MARKER: string;
  WEBGL_MARKER: string;
  GPU_KEY: string;
  auditHtml(html: string): string[];
  checkBudget(dist: string): Result;
}

const budget = (await import(pathToFileURL(SCRIPT).href)) as BudgetModule;

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Deterministic bytes that gzip hardly shrinks, so a file of `n` bytes weighs about `n` gzipped. */
function noise(n: number, seed: number): Buffer {
  const out = Buffer.alloc(n);
  let state = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < n; i += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    out[i] = state & 0xff;
  }
  return out;
}

const gz = (content: Buffer | string): number => gzipSync(content, { level: 9 }).length;

const GPU_FILE = 'assets/addon-webgl-k.js';

const GOOD_HTML = [
  '<!doctype html><html><head>',
  '<meta name="csp-nonce" content="__CSP_NONCE__">',
  '<script src="/theme-init.js"></script>',
  '<script type="module" src="/assets/index-a.js"></script>',
  '</head><body><div id="root"></div></body></html>',
].join('');

interface Fixture {
  html?: string;
  files: Record<string, Buffer>;
  manifest: Record<string, Chunk>;
  extraFiles?: Record<string, Buffer | string>;
}

function makeDist(fixture: Fixture): string {
  const root = mkdtempSync(join(tmpdir(), 'mcs-web-budget-'));
  roots.push(root);
  const dist = join(root, 'dist');
  mkdirSync(join(dist, '.vite'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), fixture.html ?? GOOD_HTML);
  writeFileSync(join(dist, '.vite', 'manifest.json'), JSON.stringify(fixture.manifest));
  for (const [file, content] of Object.entries({ ...fixture.files, ...fixture.extraFiles })) {
    mkdirSync(dirname(join(dist, file)), { recursive: true });
    writeFileSync(join(dist, file), content);
  }
  return dist;
}

/**
 * A build shaped like the real one: an entry with a shared `hooks` chunk, a Workspace page that loads the terminal page lazily, and
 * the terminal page that loads the loader, which loads xterm and its two addons lazily. `sizes` are in bytes of noise.
 */
function standardFixture(sizes: Partial<Record<string, number>> = {}, over: Partial<Fixture> = {}): Fixture {
  const n = (key: string, fallback: number): number => sizes[key] ?? fallback;
  const files: Record<string, Buffer> = {
    'assets/index-a.js': noise(n('index', 40 * KB), 1),
    'assets/hooks-b.js': noise(n('hooks', 20 * KB), 2),
    'assets/WorkspacePage-c.js': noise(n('workspace', 10 * KB), 3),
    'assets/TerminalView-d.js': noise(n('view', 6 * KB), 4),
    'assets/xterm-loader-e.js': noise(n('loader', 3 * KB), 5),
    'assets/xterm-f.js': noise(n('xterm', 70 * KB), 6),
    'assets/addon-fit-g.js': noise(n('fit', 1 * KB), 7),
    'assets/addon-web-links-h.js': noise(n('links', 2 * KB), 8),
    'assets/addon-unicode11-j.js': noise(n('unicode', 3 * KB), 10),
    // the GPU renderer: its own lazy chunk, which carries the text that only the addon has
    'assets/addon-webgl-k.js': Buffer.concat([noise(n('gpu', 30 * KB), 14), Buffer.from('webglcontextlost')]),
    'assets/index-a.css': noise(n('css', 12 * KB), 9),
  };
  const manifest: Record<string, Chunk> = {
    'index.html': {
      file: 'assets/index-a.js',
      isEntry: true,
      imports: ['_hooks-b.js'],
      dynamicImports: ['src/pages/WorkspacePage.tsx'],
    },
    '_hooks-b.js': { file: 'assets/hooks-b.js' },
    'src/pages/WorkspacePage.tsx': {
      file: 'assets/WorkspacePage-c.js',
      isDynamicEntry: true,
      imports: ['_hooks-b.js'],
      dynamicImports: ['src/terminal/TerminalView.tsx'],
    },
    'src/terminal/TerminalView.tsx': {
      file: 'assets/TerminalView-d.js',
      isDynamicEntry: true,
      imports: ['_hooks-b.js', '_xterm-loader-e.js'],
    },
    '_xterm-loader-e.js': {
      file: 'assets/xterm-loader-e.js',
      dynamicImports: [
        'node_modules/@xterm/xterm/lib/xterm.mjs',
        'node_modules/@xterm/addon-fit/lib/addon-fit.mjs',
        'node_modules/@xterm/addon-web-links/lib/addon-web-links.mjs',
        'node_modules/@xterm/addon-unicode11/lib/addon-unicode11.mjs',
        'node_modules/@xterm/addon-webgl/lib/addon-webgl.mjs',
      ],
    },
    'node_modules/@xterm/xterm/lib/xterm.mjs': { file: 'assets/xterm-f.js', isDynamicEntry: true },
    'node_modules/@xterm/addon-fit/lib/addon-fit.mjs': { file: 'assets/addon-fit-g.js', isDynamicEntry: true },
    'node_modules/@xterm/addon-web-links/lib/addon-web-links.mjs': {
      file: 'assets/addon-web-links-h.js',
      isDynamicEntry: true,
    },
    'node_modules/@xterm/addon-unicode11/lib/addon-unicode11.mjs': {
      file: 'assets/addon-unicode11-j.js',
      isDynamicEntry: true,
    },
    // the chunk file does not need to be named after the package: the partition reads the manifest key (the module path)
    'node_modules/@xterm/addon-webgl/lib/addon-webgl.mjs': { file: 'assets/addon-webgl-k.js', isDynamicEntry: true },
  };
  return { files, manifest, ...over };
}

function row(result: Result, name: string): Row {
  const found = result.rows.find((r) => r.name === name);
  if (found === undefined) throw new Error(`no row ${name}: ${result.rows.map((r) => r.name).join(', ')}`);
  return found;
}

describe('LIMITS', () => {
  it('holds the numbers of ADR 0101: initial JS with headroom, css 30, all JS, terminal chunk and GPU chunk', () => {
    // 191.2 kB measured on a fresh build plus 30 kB (ADR 0101), never above 230 kB
    expect(budget.LIMITS.initialJs).toBe(INITIAL_JS_LIMIT_KB * KB);
    expect(budget.LIMITS.initialJs).toBeLessThanOrEqual(230 * KB);
    expect(budget.LIMITS.css).toBe(30 * KB);
    // measured on a fresh build plus ten percent for the two chunks (ADR 0135); all JS leaves the optional GPU chunk out
    expect(budget.LIMITS.terminalJs).toBe(TERMINAL_LIMIT_KB * KB);
    expect(budget.LIMITS.terminalGpuJs).toBe(GPU_LIMIT_KB * KB);
    // 496.5 kB measured with the Workspace drawn through the layout host, plus ten percent (ADR 0101, ADR 0126)
    expect(budget.LIMITS.allJs).toBe(ALL_JS_LIMIT_KB * KB);
    // 17.5 kB measured on a build that loads the renderer, plus ten percent (ADR 0125)
    expect(budget.LIMITS.layoutJs).toBe(LAYOUT_LIMIT_KB * KB);
  });

  // The sums of 475 and then 480 kB (ADR 0135, ADR 0107) gave way to the owner decision of 2026-12-25: the All JS row may be raised
  // for the layout and control screens, each time to the measured value plus 10 percent, never above 600 kB (ADR 0101)
  it('keeps all JS plus the GPU chunk within the ceiling the owner set (ADR 0101)', () => {
    expect(budget.LIMITS.allJs + budget.LIMITS.terminalGpuJs).toBeLessThanOrEqual(ALL_JS_CEILING_KB * KB);
  });

  it('names the module path that marks the GPU chunk, and the text only its code carries', () => {
    expect(budget.GPU_KEY).toBe('/@xterm/addon-webgl/');
    expect(budget.WEBGL_MARKER).toBe('webglcontextlost');
  });

  it('names the module that opens the layout chunk, and the text only the splitter library carries', () => {
    expect(budget.LAYOUT_ENTRIES).toEqual(['src/layout-host/LayoutRenderer.tsx']);
    expect(budget.SPLITTER_MARKER).toBe('data-separator-overlay');
    // the marker is in the pinned library, so the two checks on it do not pass on nothing
    const library = join(RUNTIME, 'node_modules', 'react-resizable-panels', 'dist', 'react-resizable-panels.js');
    expect(readFileSync(library, 'utf8')).toContain(budget.SPLITTER_MARKER);
  });

  it('names the two files that open the terminal chunk', () => {
    expect(budget.TERMINAL_ENTRIES).toEqual(['src/terminal/TerminalView.tsx', 'src/terminal/xterm-loader.ts']);
  });
});

const INITIAL_JS_LIMIT_KB = 221;
const ALL_JS_LIMIT_KB = 546;
const ALL_JS_CEILING_KB = 600;
const TERMINAL_LIMIT_KB = 105;
const GPU_LIMIT_KB = 34;
const LAYOUT_LIMIT_KB = 20;

describe('checkBudget: the six rows', () => {
  it('passes a build within budget and prints the rows in order', () => {
    const result = budget.checkBudget(makeDist(standardFixture()));
    expect(result.problems).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.rows.map((r) => r.name)).toEqual([
      'Initial JS (gzip)',
      'All JS (gzip)',
      'Terminal chunk (gzip)',
      'Terminal GPU chunk (gzip)',
      'Layout chunk (gzip)',
      'CSS total (gzip)',
    ]);
    expect(result.rows.every((r) => r.ok)).toBe(true);
    expect(result.rows.map((r) => r.limit)).toEqual([
      budget.LIMITS.initialJs,
      budget.LIMITS.allJs,
      budget.LIMITS.terminalJs,
      budget.LIMITS.terminalGpuJs,
      budget.LIMITS.layoutJs,
      budget.LIMITS.css,
    ]);
  });

  it('measures the initial JS as the entry and its static imports only', () => {
    const fixture = standardFixture();
    const result = budget.checkBudget(makeDist(fixture));
    const expected = gz(fixture.files['assets/index-a.js'] ?? '') + gz(fixture.files['assets/hooks-b.js'] ?? '');
    expect(row(result, 'Initial JS (gzip)').size).toBe(expected);
  });

  it('measures all JS as every .js file of the build except the optional GPU chunk (ADR 0135)', () => {
    const fixture = standardFixture();
    const result = budget.checkBudget(makeDist(fixture));
    const expected = Object.entries(fixture.files)
      .filter(([file]) => file.endsWith('.js') && file !== GPU_FILE)
      .reduce((sum, [, content]) => sum + gz(content), 0);
    expect(row(result, 'All JS (gzip)').size).toBe(expected);
  });

  it('measures the css as every .css file of the build', () => {
    const fixture = standardFixture();
    const result = budget.checkBudget(makeDist(fixture));
    expect(row(result, 'CSS total (gzip)').size).toBe(gz(fixture.files['assets/index-a.css'] ?? ''));
  });

  it.each([
    ['initial JS', { index: budget.LIMITS.initialJs }, 'Initial JS (gzip)'],
    ['all JS', { workspace: 500 * KB }, 'All JS (gzip)'],
    ['css', { css: 31 * KB }, 'CSS total (gzip)'],
  ])('fails when the %s is over its limit', (_name, sizes, rowName) => {
    const result = budget.checkBudget(makeDist(standardFixture(sizes)));
    expect(row(result, rowName).ok).toBe(false);
    expect(result.exitCode).toBe(1);
  });

  it('fails for a missing manifest with exit code 2', () => {
    const dist = makeDist(standardFixture());
    rmSync(join(dist, '.vite'), { recursive: true });
    const result = budget.checkBudget(dist);
    expect(result.exitCode).toBe(2);
    expect(result.problems[0]).toMatch(/manifest/);
  });
});

describe('checkBudget: the terminal chunk', () => {
  it('sums every file reachable from the terminal page through imports and dynamic imports, minus the initial set', () => {
    const fixture = standardFixture();
    const result = budget.checkBudget(makeDist(fixture));
    const parts = [
      'TerminalView-d',
      'xterm-loader-e',
      'xterm-f',
      'addon-fit-g',
      'addon-web-links-h',
      'addon-unicode11-j',
    ];
    const expected = parts.reduce((sum, p) => sum + gz(fixture.files[`assets/${p}.js`] ?? ''), 0);
    const terminal = row(result, 'Terminal chunk (gzip)');
    expect(terminal.size).toBe(expected);
    // the shared hooks chunk is in the initial set and the Workspace page is not part of the terminal
    expect(terminal.size).toBeLessThan(expected + gz(fixture.files['assets/hooks-b.js'] ?? ''));
    expect(terminal.ok).toBe(true);
  });

  it('counts a chunk the terminal shares with a page that is not initial', () => {
    const fixture = standardFixture();
    fixture.files['assets/shared-x.js'] = noise(5 * KB, 11);
    fixture.manifest['_shared-x.js'] = { file: 'assets/shared-x.js' };
    const view = fixture.manifest['src/terminal/TerminalView.tsx'];
    if (view === undefined) throw new Error('fixture');
    view.imports = [...(view.imports ?? []), '_shared-x.js'];
    const result = budget.checkBudget(makeDist(fixture));
    const plain = budget.checkBudget(makeDist(standardFixture()));
    expect(row(result, 'Terminal chunk (gzip)').size).toBe(
      row(plain, 'Terminal chunk (gzip)').size + gz(fixture.files['assets/shared-x.js'] ?? ''),
    );
  });

  it('does not walk into the entry: the terminal page imports it, and its dynamic imports are every other page', () => {
    const fixture = standardFixture();
    fixture.files['assets/OtherPage-z.js'] = noise(30 * KB, 12);
    fixture.manifest['src/pages/OtherPage.tsx'] = { file: 'assets/OtherPage-z.js', isDynamicEntry: true };
    const entry = fixture.manifest['index.html'];
    const view = fixture.manifest['src/terminal/TerminalView.tsx'];
    if (entry === undefined || view === undefined) throw new Error('fixture');
    entry.dynamicImports = [...(entry.dynamicImports ?? []), 'src/pages/OtherPage.tsx'];
    view.imports = [...(view.imports ?? []), 'index.html'];
    const result = budget.checkBudget(makeDist(fixture));
    const plain = budget.checkBudget(makeDist(standardFixture()));
    expect(row(result, 'Terminal chunk (gzip)').size).toBe(row(plain, 'Terminal chunk (gzip)').size);
  });

  it('does not count what the page that loads the terminal fetches anyway: that page, and the chunks it imports', () => {
    const fixture = standardFixture();
    fixture.files['assets/pane-y.js'] = noise(20 * KB, 13);
    fixture.manifest['_pane-y.js'] = { file: 'assets/pane-y.js' };
    const page = fixture.manifest['src/pages/WorkspacePage.tsx'];
    const view = fixture.manifest['src/terminal/TerminalView.tsx'];
    if (page === undefined || view === undefined) throw new Error('fixture');
    page.imports = [...(page.imports ?? []), '_pane-y.js'];
    // the bundler leaves a module out of a shared chunk when the lazily loaded page can count on its importer: the page chunk is imported
    view.imports = [...(view.imports ?? []), '_pane-y.js', 'src/pages/WorkspacePage.tsx'];
    const result = budget.checkBudget(makeDist(fixture));
    const plain = budget.checkBudget(makeDist(standardFixture()));
    expect(row(result, 'Terminal chunk (gzip)').size).toBe(row(plain, 'Terminal chunk (gzip)').size);
  });

  it('is measured from the loader alone while the page does not exist yet', () => {
    const fixture = standardFixture();
    delete fixture.manifest['src/terminal/TerminalView.tsx'];
    fixture.manifest['src/terminal/xterm-loader.ts'] = {
      ...(fixture.manifest['_xterm-loader-e.js'] ?? { file: '' }),
      isDynamicEntry: true,
    };
    delete fixture.manifest['_xterm-loader-e.js'];
    const result = budget.checkBudget(makeDist(fixture));
    const expected = ['xterm-loader-e', 'xterm-f', 'addon-fit-g', 'addon-web-links-h', 'addon-unicode11-j'].reduce(
      (sum, p) => sum + gz(fixture.files[`assets/${p}.js`] ?? ''),
      0,
    );
    expect(row(result, 'Terminal chunk (gzip)').size).toBe(expected);
    // the GPU chunk is reachable from the loader too, and still is not part of this row
    expect(row(result, 'Terminal GPU chunk (gzip)').size).toBe(gz(fixture.files[GPU_FILE] ?? ''));
  });

  it('is zero, and says why, when the build has no terminal at all', () => {
    const fixture = standardFixture();
    const manifest = Object.fromEntries(
      Object.entries(fixture.manifest).filter(([key]) => !/terminal|xterm|addon/.test(key)),
    );
    // the build has no GPU chunk either, so its file is not there
    const files = Object.fromEntries(Object.entries(fixture.files).filter(([file]) => file !== GPU_FILE));
    const result = budget.checkBudget(makeDist({ ...fixture, files, manifest }));
    const terminal = row(result, 'Terminal chunk (gzip)');
    expect(terminal.size).toBe(0);
    expect(terminal.ok).toBe(true);
    expect(terminal.note).toMatch(/no terminal/i);
    expect(result.problems).toEqual([]);
  });

  it('leaves the GPU chunk out of the terminal row, wherever the manifest lists it', () => {
    const withGpu = budget.checkBudget(makeDist(standardFixture()));
    const bigGpu = budget.checkBudget(makeDist(standardFixture({ gpu: 38 * KB })));
    expect(row(bigGpu, 'Terminal chunk (gzip)').size).toBe(row(withGpu, 'Terminal chunk (gzip)').size);
    expect(row(bigGpu, 'All JS (gzip)').size).toBe(row(withGpu, 'All JS (gzip)').size);
    expect(row(bigGpu, 'Terminal GPU chunk (gzip)').size).toBeGreaterThan(
      row(withGpu, 'Terminal GPU chunk (gzip)').size,
    );
  });

  it('fails when the terminal chunk is over its limit', () => {
    const result = budget.checkBudget(makeDist(standardFixture({ xterm: budget.LIMITS.terminalJs + KB })));
    expect(row(result, 'Terminal chunk (gzip)').ok).toBe(false);
    expect(result.exitCode).toBe(1);
  });

  it('passes a terminal chunk just under the limit', () => {
    const base = budget.checkBudget(makeDist(standardFixture()));
    const room = budget.LIMITS.terminalJs - row(base, 'Terminal chunk (gzip)').size;
    expect(room).toBeGreaterThan(0);
    // noise gzips to a little more than its length, so keep a margin
    const fits = budget.checkBudget(makeDist(standardFixture({ xterm: 70 * KB + room - 500 })));
    const terminal = row(fits, 'Terminal chunk (gzip)');
    expect(terminal.size).toBeGreaterThan(budget.LIMITS.terminalJs - 1000);
    expect(terminal.ok).toBe(true);
  });
});

describe('checkBudget: the GPU chunk (ADR 0135)', () => {
  it('weighs the chunks whose manifest key holds the webgl addon, not the file name', () => {
    const fixture = standardFixture();
    const result = budget.checkBudget(makeDist(fixture));
    const gpu = row(result, 'Terminal GPU chunk (gzip)');
    expect(gpu.size).toBe(gz(fixture.files[GPU_FILE] ?? ''));
    expect(gpu.limit).toBe(budget.LIMITS.terminalGpuJs);
    expect(gpu.ok).toBe(true);
    expect(gpu.note).toBeUndefined();
  });

  it('fails when the GPU chunk is over its own cap, and only that row', () => {
    const result = budget.checkBudget(makeDist(standardFixture({ gpu: budget.LIMITS.terminalGpuJs + KB })));
    expect(row(result, 'Terminal GPU chunk (gzip)').ok).toBe(false);
    expect(row(result, 'All JS (gzip)').ok).toBe(true);
    expect(row(result, 'Terminal chunk (gzip)').ok).toBe(true);
    expect(result.exitCode).toBe(1);
  });

  it('is zero, and says so, in a build with no GPU chunk', () => {
    const fixture = standardFixture();
    const manifest = Object.fromEntries(
      Object.entries(fixture.manifest).filter(([key]) => !key.includes('addon-webgl')),
    );
    const loader = manifest['_xterm-loader-e.js'];
    if (loader === undefined) throw new Error('fixture');
    loader.dynamicImports = (loader.dynamicImports ?? []).filter((key) => !key.includes('addon-webgl'));
    const files = Object.fromEntries(Object.entries(fixture.files).filter(([file]) => file !== GPU_FILE));
    const result = budget.checkBudget(makeDist({ ...fixture, files, manifest }));
    const gpu = row(result, 'Terminal GPU chunk (gzip)');
    expect(gpu.size).toBe(0);
    expect(gpu.ok).toBe(true);
    expect(gpu.note).toBe('no GPU chunk in this build');
    expect(result.problems).toEqual([]);
  });

  it('allows the text of the addon in the GPU chunk itself', () => {
    const result = budget.checkBudget(makeDist(standardFixture()));
    expect(result.problems).toEqual([]);
  });

  it('fails when the renderer is in an initial chunk', () => {
    const fixture = standardFixture();
    fixture.files['assets/hooks-b.js'] = Buffer.concat([noise(20 * KB, 2), Buffer.from(budget.WEBGL_MARKER)]);
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toContain('the WebGL renderer is in the initial chunks: assets/hooks-b.js');
    expect(result.exitCode).toBe(1);
  });

  it('fails when the renderer is in the terminal chunk, outside its own chunk', () => {
    const fixture = standardFixture();
    fixture.files['assets/xterm-loader-e.js'] = Buffer.concat([noise(3 * KB, 5), Buffer.from(budget.WEBGL_MARKER)]);
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toContain('the WebGL renderer is in the terminal chunk: assets/xterm-loader-e.js');
    expect(result.exitCode).toBe(1);
  });

  it('fails when the addon was bundled into a chunk that is not named by its module path', () => {
    const fixture = standardFixture();
    const manifest = Object.fromEntries(
      Object.entries(fixture.manifest).filter(([key]) => !key.includes('addon-webgl')),
    );
    const loader = manifest['_xterm-loader-e.js'];
    if (loader === undefined) throw new Error('fixture');
    loader.dynamicImports = (loader.dynamicImports ?? []).filter((key) => !key.includes('addon-webgl'));
    const files = { ...fixture.files };
    files['assets/xterm-f.js'] = Buffer.concat([noise(70 * KB, 6), Buffer.from(budget.WEBGL_MARKER)]);
    const result = budget.checkBudget(makeDist({ ...fixture, files, manifest }));
    expect(result.problems).toContain('the WebGL renderer is in the terminal chunk: assets/xterm-f.js');
    expect(row(result, 'Terminal GPU chunk (gzip)').note).toBe('no GPU chunk in this build');
  });
});

/** The standard build with a layout renderer that the Workspace page loads lazily, and that holds the splitter library. */
function layoutFixture(size = 15 * KB): Fixture {
  const fixture = standardFixture();
  fixture.files['assets/LayoutRenderer-m.js'] = Buffer.concat([noise(size, 15), Buffer.from(budget.SPLITTER_MARKER)]);
  fixture.manifest['src/layout-host/LayoutRenderer.tsx'] = {
    file: 'assets/LayoutRenderer-m.js',
    isDynamicEntry: true,
    imports: ['_hooks-b.js', 'src/pages/WorkspacePage.tsx', 'index.html'],
  };
  const page = fixture.manifest['src/pages/WorkspacePage.tsx'];
  if (page === undefined) throw new Error('fixture');
  page.dynamicImports = [...(page.dynamicImports ?? []), 'src/layout-host/LayoutRenderer.tsx'];
  return fixture;
}

describe('checkBudget: the layout chunk (ADR 0125)', () => {
  it('weighs what the renderer fetches that the entry and the page before it have not', () => {
    const fixture = layoutFixture();
    const result = budget.checkBudget(makeDist(fixture));
    const layout = row(result, 'Layout chunk (gzip)');
    expect(layout.size).toBe(gz(fixture.files['assets/LayoutRenderer-m.js'] ?? ''));
    expect(layout.ok).toBe(true);
    expect(layout.note).toBeUndefined();
    expect(result.problems).toEqual([]);
    // the terminal row does not change, and all JS counts the layout chunk
    const plain = budget.checkBudget(makeDist(standardFixture()));
    expect(row(result, 'Terminal chunk (gzip)').size).toBe(row(plain, 'Terminal chunk (gzip)').size);
    expect(row(result, 'All JS (gzip)').size).toBe(row(plain, 'All JS (gzip)').size + layout.size);
  });

  it('is zero, and says why, while nothing loads the renderer', () => {
    const result = budget.checkBudget(makeDist(standardFixture()));
    expect(row(result, 'Layout chunk (gzip)')).toMatchObject({
      size: 0,
      ok: true,
      note: 'no layout entry in this build',
    });
  });

  it('fails when the layout chunk is over its own cap, and only that row', () => {
    const result = budget.checkBudget(makeDist(layoutFixture(budget.LIMITS.layoutJs + KB)));
    expect(result.rows.filter((r) => !r.ok).map((r) => r.name)).toEqual(['Layout chunk (gzip)']);
    expect(result.exitCode).toBe(1);
  });

  it('fails when the splitter library is in an initial chunk', () => {
    const fixture = layoutFixture();
    fixture.files['assets/hooks-b.js'] = Buffer.concat([noise(20 * KB, 2), Buffer.from(budget.SPLITTER_MARKER)]);
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toContain('the splitter library is in the initial chunks: assets/hooks-b.js');
    expect(result.exitCode).toBe(1);
  });

  it('fails when a page holds the splitter library because it imports the renderer statically', () => {
    const fixture = standardFixture();
    fixture.files['assets/WorkspacePage-c.js'] = Buffer.concat([
      noise(10 * KB, 3),
      Buffer.from(budget.SPLITTER_MARKER),
    ]);
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toContain('the splitter library is outside the layout chunk: assets/WorkspacePage-c.js');
    expect(result.exitCode).toBe(1);
  });
});

describe('checkBudget: xterm in the initial chunks', () => {
  const MARKER = '/* xterm-dom-renderer-owner-1 */';

  it('knows what marks xterm by content', () => {
    expect(budget.XTERM_MARKER).toBe('xterm-dom-renderer-owner');
  });

  it('fails when the code of xterm is in an initial chunk', () => {
    const fixture = standardFixture();
    fixture.files['assets/hooks-b.js'] = Buffer.concat([noise(20 * KB, 2), Buffer.from(MARKER)]);
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toContain('xterm is in the initial chunks: assets/hooks-b.js');
    expect(result.exitCode).toBe(1);
  });

  it('fails when the entry itself holds xterm', () => {
    const fixture = standardFixture();
    fixture.files['assets/index-a.js'] = Buffer.concat([noise(40 * KB, 1), Buffer.from(MARKER)]);
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toContain('xterm is in the initial chunks: assets/index-a.js');
  });

  it('fails when an initial chunk imports the terminal page statically', () => {
    const fixture = standardFixture();
    const entry = fixture.manifest['index.html'];
    if (entry === undefined) throw new Error('fixture');
    entry.imports = [...(entry.imports ?? []), 'src/terminal/TerminalView.tsx'];
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toContain('xterm is in the initial chunks: assets/TerminalView-d.js');
    expect(result.exitCode).toBe(1);
  });

  it('allows the loader itself in the first load: it imports xterm only lazily and holds none of its code', () => {
    const fixture = standardFixture();
    const entry = fixture.manifest['index.html'];
    if (entry === undefined) throw new Error('fixture');
    entry.imports = [...(entry.imports ?? []), '_xterm-loader-e.js'];
    const result = budget.checkBudget(makeDist(fixture));
    expect(result.problems).toEqual([]);
  });

  it('does not mistake a dynamic import of the terminal for an initial one', () => {
    const result = budget.checkBudget(makeDist(standardFixture()));
    expect(result.problems.filter((p) => p.startsWith('xterm'))).toEqual([]);
  });
});

describe('auditHtml', () => {
  it('accepts the page shape of the build', () => {
    expect(budget.auditHtml(GOOD_HTML)).toEqual([]);
  });

  it('accepts either order of the attributes of the nonce tag and a self-closing tag', () => {
    expect(
      budget.auditHtml(
        GOOD_HTML.replace(
          '<meta name="csp-nonce" content="__CSP_NONCE__">',
          '<meta content="__CSP_NONCE__" name="csp-nonce" />',
        ),
      ),
    ).toEqual([]);
  });

  it('requires the csp-nonce tag with the placeholder: without it the server cannot give xterm a nonce', () => {
    const without = GOOD_HTML.replace('<meta name="csp-nonce" content="__CSP_NONCE__">', '');
    expect(budget.auditHtml(without)).toEqual([
      'index.html must carry <meta name="csp-nonce" content="__CSP_NONCE__"> exactly once',
    ]);
    const wrong = GOOD_HTML.replace('__CSP_NONCE__', 'abc');
    expect(budget.auditHtml(wrong)).toHaveLength(1);
  });

  it('allows the tag only once', () => {
    const twice = GOOD_HTML.replace('<script src', '<meta name="csp-nonce" content="__CSP_NONCE__"><script src');
    expect(budget.auditHtml(twice)).toHaveLength(1);
  });

  it('still reports an inline script, a second module script and an external URL', () => {
    expect(budget.auditHtml(GOOD_HTML.replace('<div id', '<script>run()</script><div id'))).toContain(
      'index.html has an inline script body',
    );
    expect(
      budget.auditHtml(GOOD_HTML.replace('<div id', '<script type="module" src="/b.js"></script><div id')),
    ).toEqual(['index.html must have exactly one module script, found 2']);
    expect(budget.auditHtml(GOOD_HTML.replace('<div id', '<link href="https://example.invalid/x"><div id'))).toEqual([
      'index.html contains an http:// or https:// URL',
    ]);
  });

  it('is satisfied by the index.html of the web package', () => {
    const html = readFileSync(join(RUNTIME, 'packages', 'web', 'index.html'), 'utf8');
    // the source page names the entry as /src/main.tsx; the audit reads shapes, not names
    expect(budget.auditHtml(html)).toEqual([]);
    expect(html).toContain('<meta name="csp-nonce" content="__CSP_NONCE__" />');
  });

  it('fails a build whose index.html lost the tag', () => {
    const fixture = standardFixture();
    const result = budget.checkBudget(
      makeDist({ ...fixture, html: GOOD_HTML.replace('<meta name="csp-nonce" content="__CSP_NONCE__">', '') }),
    );
    expect(result.exitCode).toBe(1);
    expect(result.problems.join('\n')).toMatch(/csp-nonce/);
  });
});

describe('the command line', () => {
  function run(dist: string): { status: number | null; out: string } {
    const result = spawnSync(process.execPath, [SCRIPT, '--dist', dist], { encoding: 'utf8' });
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  }

  it('prints a table with the terminal row and exits 0 within budget, and writes the report', () => {
    const dist = makeDist(standardFixture());
    const { status, out } = run(dist);
    expect(status).toBe(0);
    expect(out).toMatch(/^ok {2} Initial JS \(gzip\)/m);
    expect(out).toMatch(/^ok {2} Terminal chunk \(gzip\)/m);
    expect(out).toMatch(/^ok {2} Terminal GPU chunk \(gzip\)/m);
    const report = JSON.parse(readFileSync(join(dist, 'build-report.json'), 'utf8')) as {
      rows: Row[];
      problems: string[];
    };
    expect(report.rows.map((r) => r.name)).toContain('Terminal chunk (gzip)');
    expect(report.rows.map((r) => r.name)).toContain('Terminal GPU chunk (gzip)');
    expect(report.problems).toEqual([]);
  });

  it('prints FAIL lines and exits 1 when xterm is in the first load', () => {
    const fixture = standardFixture();
    fixture.files['assets/hooks-b.js'] = Buffer.concat([noise(20 * KB, 2), Buffer.from('xterm-dom-renderer-owner')]);
    const { status, out } = run(makeDist(fixture));
    expect(status).toBe(1);
    expect(out).toContain('FAIL xterm is in the initial chunks: assets/hooks-b.js');
  });

  it('exits 2 when dist is missing', () => {
    const { status } = run(join(tmpdir(), 'mcs-web-budget-does-not-exist'));
    expect(status).toBe(2);
  });
});
