// Port allocation (05 4.5, registry C32): the only free-port helper of the testkit.
import { createHash } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { resolve as resolvePath } from 'node:path';

export type PortRange = readonly [min: number, max: number];

/** Real-process Vitest tests: blocks of 50 per worker inside this range. */
export const VITEST_PORTS: PortRange = [18000, 18499];

const BLOCK_SIZE = 50;

/** The checkout whose tests run: four folders above this file (`runtime/packages/testkit/src`, or `dist` once built). */
const CHECKOUT_ROOT = resolvePath(import.meta.dirname, '..', '..', '..', '..');

/** Never touched by any test: the live monitor scan, the blog dev servers, the owner's ports (plan 3.2) and 7690, the product default (the owner's MTOP may hold it; CAW design 08, principle 9). */
const FORBIDDEN: readonly PortRange[] = [
  [7690, 7690],
  [8765, 8784],
  [3000, 3000],
  [3100, 3100],
  [8080, 8080],
  [8089, 8089],
];

/** Ports handed out by this process and not yet released with `assertPortClosed`. */
const reserved = new Set<number>();

function checkRange([min, max]: PortRange): void {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 65535 || min > max) {
    throw new RangeError(`allocatePort: not a port range: [${String(min)}, ${String(max)}]`);
  }
  for (const [lo, hi] of FORBIDDEN) {
    if (min <= hi && max >= lo) {
      throw new RangeError(
        `allocatePort: range [${String(min)}, ${String(max)}] includes forbidden ports ${String(lo)}-${String(hi)}`,
      );
    }
  }
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => {
      resolve(false);
    });
    probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });
}

/**
 * Where the checkout at `root` starts in a range of `span` ports: the same number for the same folder, spread out between
 * folders, so that two checkouts that run tests at the same time do not probe the same ports. No random and no clock (05 4.6).
 */
export function checkoutOffset(root: string, span: number): number {
  const path = resolvePath(root);
  const key = process.platform === 'win32' ? path.toLowerCase() : path;
  return createHash('sha256').update(key).digest().readUInt32BE(0) % span;
}

function workerBlock(): number {
  const pool = Number.parseInt(process.env['VITEST_POOL_ID'] ?? '', 10);
  return Number.isInteger(pool) && pool >= 1 ? pool - 1 : 0;
}

function startOfScan([min, max]: PortRange, isDefault: boolean): number {
  const span = max - min + 1;
  const block = isDefault ? workerBlock() * BLOCK_SIZE : 0;
  return min + ((checkoutOffset(CHECKOUT_ROOT, span) + block) % span);
}

/**
 * A free loopback port. Every scan starts at the `checkoutOffset` of this repository and wraps around the range. In the
 * default range `VITEST_PORTS` the block of 50 of this worker is added to it (`(VITEST_POOL_ID - 1) * 50`), so four forks
 * never meet. A port stays reserved in this process until `assertPortClosed(port)`.
 */
export async function allocatePort(range?: PortRange): Promise<number> {
  const used = range ?? VITEST_PORTS;
  checkRange(used);
  const [min, max] = used;
  const span = max - min + 1;
  const start = startOfScan(used, range === undefined);
  for (let i = 0; i < span; i += 1) {
    const port = min + ((start - min + i) % span);
    if (reserved.has(port)) continue;
    if (await isFree(port)) {
      reserved.add(port);
      return port;
    }
  }
  throw new Error(`allocatePort: no free port in ${String(min)}-${String(max)}`);
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/** Throws when something still listens on `port`; releases the reservation of `allocatePort` either way. */
export async function assertPortClosed(port: number): Promise<void> {
  reserved.delete(port);
  if ((await accepts(port)) || !(await isFree(port))) {
    throw new Error(`port ${String(port)} is still in use`);
  }
}
