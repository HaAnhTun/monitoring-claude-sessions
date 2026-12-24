import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { allocatePort, assertPortClosed, checkoutOffset, VITEST_PORTS } from './ports.ts';
import { makeTempDir } from './temp.ts';

const servers: Server[] = [];

/** The repository that holds this file, as `ports.ts` sees it. */
const CHECKOUT = resolvePath(import.meta.dirname, '..', '..', '..', '..');

/** How far `port` lies after `start` in the range, going round from its end to its beginning. */
function after(port: number, start: number, [min, max]: readonly [number, number]): number {
  const span = max - min + 1;
  return (((port - start) % span) + span) % span;
}

/** The first port a scan of `range` looks at in the checkout at `root`, for the worker with block index `block`. */
function scanStart(range: readonly [number, number], root: string, block = 0): number {
  const span = range[1] - range[0] + 1;
  return range[0] + ((checkoutOffset(root, span) + block * 50) % span);
}

/** Runs `script` with plain Node as the Vitest worker `poolId` and reads the JSON it prints. */
function runAsWorker(script: string, poolId: number): Promise<number[]> {
  return new Promise<number[]>((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', script], {
      env: { ...process.env, VITEST_POOL_ID: String(poolId) },
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve(JSON.parse(out) as number[]);
      else reject(new Error(`child ${String(poolId)} exited with ${String(code)}`));
    });
  });
}

function listenOn(port: number): Promise<void> {
  const server = createServer();
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1', exclusive: true }, resolve);
  });
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => {
            resolve();
          });
        }),
    ),
  );
});

describe('VITEST_PORTS', () => {
  it('is 18000-18499 (05 4.5)', () => {
    expect(VITEST_PORTS).toEqual([18000, 18499]);
  });
});

describe('allocatePort', () => {
  it('uses the block of 50 that belongs to VITEST_POOL_ID', async () => {
    vi.stubEnv('VITEST_POOL_ID', '3');
    const port = await allocatePort();
    expect(after(port, scanStart(VITEST_PORTS, CHECKOUT, 2), VITEST_PORTS)).toBeLessThan(50);
    await assertPortClosed(port);
  });

  it('wraps the pool id after ten blocks', async () => {
    vi.stubEnv('VITEST_POOL_ID', '11');
    const port = await allocatePort();
    expect(after(port, scanStart(VITEST_PORTS, CHECKOUT), VITEST_PORTS)).toBeLessThan(50);
    await assertPortClosed(port);
  });

  it('defaults to block 0 without a pool id', async () => {
    vi.stubEnv('VITEST_POOL_ID', '');
    const port = await allocatePort();
    expect(after(port, scanStart(VITEST_PORTS, CHECKOUT), VITEST_PORTS)).toBeLessThan(50);
    await assertPortClosed(port);
  });

  it('never hands the same port out twice while it is reserved', async () => {
    const a = await allocatePort();
    const b = await allocatePort();
    expect(a).not.toBe(b);
    await assertPortClosed(a);
    await assertPortClosed(b);
  });

  it('keeps a Playwright range inside its bounds', async () => {
    const port = await allocatePort([18500, 18599]);
    expect(port).toBeGreaterThanOrEqual(18500);
    expect(port).toBeLessThanOrEqual(18599);
    await assertPortClosed(port);
  });

  it('scans another range from the start of the checkout and skips busy ports', async () => {
    vi.stubEnv('VITEST_POOL_ID', '3');
    const first = await allocatePort([18500, 18599]);
    // no block of the worker here: a range of its own is shared by the workers of one checkout
    expect(after(first, scanStart([18500, 18599], CHECKOUT), [18500, 18599])).toBeLessThan(50);
    await assertPortClosed(first);
    await listenOn(first);
    const second = await allocatePort([18500, 18599]);
    expect(second).toBe(first === 18599 ? 18500 : first + 1);
    await assertPortClosed(second);
  });

  it('throws when the range is full', async () => {
    const only = await allocatePort([18590, 18599]);
    await assertPortClosed(only);
    await listenOn(only);
    await expect(allocatePort([only, only])).rejects.toThrow(/no free port/);
  });

  it('frees a reservation through assertPortClosed', async () => {
    const only = await allocatePort([18598, 18598]);
    await expect(allocatePort([18598, 18598])).rejects.toThrow(/no free port/);
    await assertPortClosed(only);
    await expect(allocatePort([18598, 18598])).resolves.toBe(only);
    await assertPortClosed(only);
  });

  it('rejects ranges that are not valid port ranges', async () => {
    await expect(allocatePort([18010, 18000])).rejects.toThrow(RangeError);
    await expect(allocatePort([0, 10])).rejects.toThrow(RangeError);
    await expect(allocatePort([65000, 70000])).rejects.toThrow(RangeError);
  });

  it('never returns a port of the live monitor, the blog or the owner ranges', async () => {
    for (const forbidden of [8765, 8784, 3000, 3100, 8080, 8089]) {
      await expect(allocatePort([forbidden, forbidden])).rejects.toThrow(RangeError);
    }
    await expect(allocatePort([8700, 8800])).rejects.toThrow(RangeError);
  });
});

describe('the product default port', () => {
  it('7690 is never handed out and no range that includes it is accepted (CAW 4.4)', async () => {
    await expect(allocatePort([7690, 7690])).rejects.toThrow(/forbidden ports 7690-7690/);
    await expect(allocatePort([7000, 8000])).rejects.toThrow(RangeError);
    await expect(allocatePort([7690, 18000])).rejects.toThrow(RangeError);
    await expect(allocatePort([7500, 7690])).rejects.toThrow(RangeError);
  });
});

describe('assertPortClosed', () => {
  it('resolves for a closed port', async () => {
    const port = await allocatePort([18560, 18569]);
    await expect(assertPortClosed(port)).resolves.toBeUndefined();
  });

  it('throws and names the port when something still listens', async () => {
    const port = await allocatePort([18570, 18579]);
    await listenOn(port);
    await expect(assertPortClosed(port)).rejects.toThrow(String(port));
  });
});

describe('port blocks across four forks', () => {
  it('never overlap and stay inside the block of the pool id', async () => {
    const temp = makeTempDir('ports');
    try {
      const portsUrl = pathToFileURL(join(import.meta.dirname, 'ports.ts')).href;
      const script = join(temp.path, 'child.mjs');
      writeFileSync(
        script,
        [
          `const { allocatePort } = await import(${JSON.stringify(portsUrl)});`,
          'const out = [];',
          'for (let i = 0; i < 6; i += 1) out.push(await allocatePort());',
          'process.stdout.write(JSON.stringify(out));',
        ].join('\n'),
      );
      const runs = [1, 2, 3, 4].map((poolId) => runAsWorker(script, poolId));
      const results = await Promise.all(runs);
      const seen = new Set<number>();
      results.forEach((ports, index) => {
        const block = scanStart(VITEST_PORTS, CHECKOUT, index);
        expect(ports).toHaveLength(6);
        for (const port of ports) {
          expect(after(port, block, VITEST_PORTS)).toBeLessThan(50);
          expect(seen.has(port)).toBe(false);
          seen.add(port);
        }
      });
    } finally {
      temp.remove();
    }
  });
});

describe('checkoutOffset', () => {
  const roots = Array.from({ length: 20 }, (_, i) => resolvePath('/caw-lanes', `lane-${String(i)}`));

  it('is the same for the same folder, however the path is written', () => {
    for (const root of roots) {
      expect(checkoutOffset(root, 500)).toBe(checkoutOffset(root, 500));
      expect(checkoutOffset(join(root, 'runtime', '..'), 500)).toBe(checkoutOffset(root, 500));
    }
  });

  it('stays inside the span and spreads the folders over it', () => {
    const offsets = roots.map((root) => checkoutOffset(root, 500));
    for (const offset of offsets) {
      expect(Number.isInteger(offset)).toBe(true);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(500);
    }
    expect(new Set(offsets).size).toBeGreaterThan(15);
    expect(checkoutOffset(resolvePath('/caw-lanes/a'), 1)).toBe(0);
  });

  it('ignores the letter case of the path on Windows only', () => {
    const span = 1_000_000_000;
    const lower = resolvePath('/caw-lanes/mixed-case');
    const upper = resolvePath('/CAW-LANES/MIXED-CASE');
    expect(checkoutOffset(upper, span) === checkoutOffset(lower, span)).toBe(process.platform === 'win32');
  });
});

describe('the start of a scan in another checkout', () => {
  it('follows the repository that holds ports.ts, for the default range and for a range of its own', async () => {
    const temp = makeTempDir('ports-checkout');
    try {
      // resolved, because Node loads a module under its real path and the temp folder of some systems is a link
      const checkout = join(realpathSync(temp.path), 'other-checkout');
      const src = join(checkout, 'runtime', 'packages', 'testkit', 'src');
      mkdirSync(src, { recursive: true });
      copyFileSync(join(import.meta.dirname, 'ports.ts'), join(src, 'ports.ts'));
      writeFileSync(join(src, 'package.json'), '{ "type": "module" }');
      const script = join(temp.path, 'child.mjs');
      writeFileSync(
        script,
        [
          `const { allocatePort } = await import(${JSON.stringify(pathToFileURL(join(src, 'ports.ts')).href)});`,
          'const out = [await allocatePort(), await allocatePort([18500, 18599])];',
          'process.stdout.write(JSON.stringify(out));',
        ].join('\n'),
      );
      const [fromDefault = 0, fromRange = 0] = await runAsWorker(script, 2);
      expect(after(fromDefault, scanStart(VITEST_PORTS, checkout, 1), VITEST_PORTS)).toBeLessThan(50);
      expect(after(fromRange, scanStart([18500, 18599], checkout), [18500, 18599])).toBeLessThan(50);
    } finally {
      temp.remove();
    }
  });
});
