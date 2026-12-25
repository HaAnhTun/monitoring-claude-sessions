import { describe, expect, it } from 'vitest';

import { successEnvelope } from '../index.ts';
import { CustomizeManifestSchema } from './index.ts';
import { CUSTOMIZE_BUDGETS } from './budgets.ts';
import { utf8ByteLength } from './bytes.ts';
import { buildManifest, nextSteps, type ManifestFacts } from './manifest.ts';
import { registryPanels } from './registry-port.ts';

const HASH = `sha256:${'9'.repeat(64)}`;

function facts(over: Partial<ManifestFacts> = {}): ManifestFacts {
  return {
    cli: 'caw',
    runtime: '4.0.0',
    instance: { initialized: true, running: true, url: 'http://127.0.0.1:18999', viewers: 1 },
    home: 'C:/home/someone/mcs/instances/user/customize',
    active: { layout: 'dev', builtin: false, hash: HASH, appliedAt: '2026-11-15T10:02:11.000Z' },
    pending: { proposals: 0, driftOnDisk: false },
    layouts: { builtin: 1, user: 2 },
    broken: false,
    panels: registryPanels({ kind: 'user', terminalAvailable: true, hooks: false }),
    sources: 0,
    ...over,
  };
}

/** The envelope as `--json` prints it. */
const printed = (given: ManifestFacts): string =>
  `${JSON.stringify(successEnvelope('customize', buildManifest(given)), null, 2)}\n`;

describe('the manifest', () => {
  it('parses against its schema and names the contracts, the limits and what is not available', () => {
    const manifest = CustomizeManifestSchema.parse(buildManifest(facts()));
    expect(manifest).toMatchObject({
      contract: { customize: 1, layout: 'caw.layout/1', runtime: '4.0.0' },
      health: 'ok',
      counts: { panels: { available: 9, unavailable: 0 }, sources: 0 },
      limits: { panels: 24, depth: 6, visibleTerminals: 2, layoutBytes: 262_144 },
    });
    expect(manifest.notAvailable.map((entry) => entry.id)).toEqual(['panel.git', 'mods.code', 'theme']);
  });

  it('lists the panels that cannot run with their reason', () => {
    const manifest = buildManifest(
      facts({ panels: registryPanels({ kind: 'task', terminalAvailable: false, hooks: false }) }),
    );
    const rows = manifest.notAvailable.filter((entry) => entry.id.startsWith('caw.'));
    expect(rows.map((entry) => entry.id)).toEqual(['caw.projects', 'caw.terminal']);
    expect(rows.map((entry) => entry.why)).toEqual(Array(2).fill('not available in a task monitor'));
    expect(manifest.counts.panels).toEqual({ available: 7, unavailable: 2 });
  });

  it.each([
    ['a broken folder', { broken: true, active: null }, 'degraded'],
    ['a layout that was edited', { pending: { proposals: 0, driftOnDisk: true } }, 'ok'],
    ['proposals that wait', { pending: { proposals: 2, driftOnDisk: false } }, 'ok'],
    [
      'a machine where the app never ran',
      { instance: { initialized: false, running: false, url: null, viewers: null }, home: null, active: null },
      'ok',
    ],
    ['a running app with viewers', { instance: { initialized: true, running: true, url: 'u', viewers: 3 } }, 'ok'],
  ] as const)('answers %s', (_what, over, health) => {
    const manifest = CustomizeManifestSchema.parse(buildManifest(facts(over)));
    expect(manifest.health).toBe(health);
  });

  it('names the built-in default when no layout could be read', () => {
    expect(buildManifest(facts({ active: null })).active).toEqual({
      layout: 'default',
      builtin: true,
      hash: null,
      appliedAt: null,
    });
  });

  it.each([
    [{ broken: true, pending: { proposals: 3, driftOnDisk: true } }, ['caw layout status', 'caw layout show --json']],
    [
      { broken: false, pending: { proposals: 1, driftOnDisk: false } },
      ['caw layout proposals', 'caw layout show --json'],
    ],
    [
      { broken: false, pending: { proposals: 0, driftOnDisk: true } },
      ['caw layout proposals', 'caw layout show --json'],
    ],
    [
      { broken: false, pending: { proposals: 0, driftOnDisk: false } },
      ['caw layout show --json', 'caw customize catalog panels', 'caw customize schema ops'],
    ],
  ] as const)('suggests the next commands (%#)', (given, next) => {
    expect(nextSteps({ cli: 'caw', ...given })).toEqual(next);
    for (const command of next) expect(command).not.toContain('start');
  });

  it('fits its budget with the longest realistic facts', () => {
    const longest = facts({
      // a Windows path of 90 characters, whose backslashes print doubled
      home: `C:\\Users\\${'a'.repeat(38)}\\AppData\\Local\\mcs\\instances\\user\\customize`,
      instance: { initialized: true, running: true, url: 'http://127.0.0.1:65535', viewers: 99 },
      active: { layout: 'a'.repeat(40), builtin: false, hash: HASH, appliedAt: '2026-11-15T10:02:11.000Z' },
      pending: { proposals: 20, driftOnDisk: true },
      layouts: { builtin: 1, user: 24 },
      broken: true,
      panels: registryPanels({ kind: 'task', terminalAvailable: false, hooks: false }),
    });
    expect(longest.home).toHaveLength(90);
    expect(utf8ByteLength(printed(longest))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.manifest);
  });
});
