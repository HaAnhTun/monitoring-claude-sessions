// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { GPU_KEY, LIMITS, checkBudget, type BudgetResult, type BudgetRow } from '../../scripts/check-bundle-budget.mjs';

// The three answers of the bundle budget that `npm run build` relies on (ADR 0101): over budget, over the cap of a chunk, and no
// manifest to measure. Each runs `checkBudget` on a synthetic `dist`. The full matrix (the manifest graph, the xterm and WebGL
// checks, the audit of index.html, the command line) is in `tests/tooling/web-bundle-budget.test.ts`.

const KB = 1000;
/** ADR 0101: the initial JS may never be allowed more than this. */
const INITIAL_JS_CEILING = 230 * KB;

const HTML = [
  '<!doctype html><html><head>',
  '<meta name="csp-nonce" content="__CSP_NONCE__">',
  '<script src="/theme-init.js"></script>',
  '<script type="module" src="/assets/index.js"></script>',
  '</head><body><div id="root"></div></body></html>',
].join('');

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Sizes {
  readonly initial?: number;
  readonly terminal?: number;
  readonly gpu?: number;
  readonly layout?: number;
}

/** A build of four chunks: the entry and three lazy ones (the terminal page, the GPU renderer, the layout renderer). Random bytes do not shrink under gzip. */
function makeDist({ initial = 40 * KB, terminal = 40 * KB, gpu = 20 * KB, layout = 10 * KB }: Sizes = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'mcs-budget-'));
  roots.push(root);
  const dist = join(root, 'dist');
  const gpuKey = `node_modules${GPU_KEY}lib/addon-webgl.mjs`;
  const manifest = {
    'index.html': {
      file: 'assets/index.js',
      isEntry: true,
      dynamicImports: ['src/terminal/TerminalView.tsx', 'src/layout-host/LayoutRenderer.tsx'],
    },
    'src/layout-host/LayoutRenderer.tsx': { file: 'assets/LayoutRenderer.js' },
    'src/terminal/TerminalView.tsx': { file: 'assets/TerminalView.js', dynamicImports: [gpuKey] },
    [gpuKey]: { file: 'assets/gpu.js' },
  };
  const files: Record<string, Buffer | string> = {
    'index.html': HTML,
    '.vite/manifest.json': JSON.stringify(manifest),
    'assets/index.js': randomBytes(initial),
    'assets/TerminalView.js': randomBytes(terminal),
    'assets/gpu.js': randomBytes(gpu),
    'assets/LayoutRenderer.js': randomBytes(layout),
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, file)), { recursive: true });
    writeFileSync(join(dist, file), content);
  }
  return dist;
}

/** The names of the rows that are over their limit. */
const over = (result: BudgetResult): string[] => result.rows.filter((row: BudgetRow) => !row.ok).map((row) => row.name);

describe('the bundle budget', () => {
  it('passes a small build, and an initial load above 200 kB that is within the headroom of ADR 0101', () => {
    expect(checkBudget(makeDist()).exitCode).toBe(0);
    const grown = checkBudget(makeDist({ initial: 215 * KB }));
    expect(over(grown)).toEqual([]);
    expect(grown.exitCode).toBe(0);
    expect(LIMITS.initialJs).toBeLessThanOrEqual(INITIAL_JS_CEILING);
  });

  it('fails a build that is over budget', () => {
    const result = checkBudget(makeDist({ initial: LIMITS.initialJs + KB }));
    expect(over(result)).toEqual(['Initial JS (gzip)']);
    expect(result.exitCode).toBe(1);
  });

  it.each([
    ['terminal chunk', { terminal: LIMITS.terminalJs + KB }, 'Terminal chunk (gzip)'],
    ['GPU chunk', { gpu: LIMITS.terminalGpuJs + KB }, 'Terminal GPU chunk (gzip)'],
    ['layout chunk', { layout: LIMITS.layoutJs + KB }, 'Layout chunk (gzip)'],
  ])('fails when the %s is over its own cap, whatever the file is named', (_name, sizes, row) => {
    const result = checkBudget(makeDist(sizes));
    expect(over(result)).toEqual([row]);
    expect(result.exitCode).toBe(1);
  });

  it('answers 2 and no rows for a build without a manifest', () => {
    const dist = makeDist();
    rmSync(join(dist, '.vite'), { recursive: true });
    const result = checkBudget(dist);
    expect(result.exitCode).toBe(2);
    expect(result.rows).toEqual([]);
    expect(result.problems.join('\n')).toMatch(/manifest/);
  });
});
