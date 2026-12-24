// Whether this process is elevated on Windows (CAW-80, ADR 0114): the reading of `whoami /groups` on invented fixtures and the
// probe over a scripted program. Nothing here starts `whoami`; the real one is the business of a pty test (TC-SPN-04, CAW-87).
import { describe, expect, it } from 'vitest';

import { elevationProbeOf, integrityLevelOf, probeElevation, type ElevationDeps } from './elevation.ts';
import type { ChildResult, ChildSpec } from './exec.ts';

// FIXTURE: invented data for tests. The shape of the group list of `whoami /groups`; only the integrity SID is read.
const groups = (rid: string, label = 'Mandatory Label\\Some Mandatory Level'): string =>
  [
    'GROUP INFORMATION',
    '-----------------',
    '',
    'Group Name              Type             SID          Attributes',
    '======================= ================ ============ ==================================================',
    'Everyone                Well-known group S-1-1-0      Mandatory group, Enabled by default, Enabled group',
    'BUILTIN\\Users           Alias            S-1-5-32-545 Mandatory group, Enabled by default, Enabled group',
    `${label} Label            S-1-16-${rid}`,
    '',
  ].join('\r\n');

const WHOAMI = 'C:\\Windows\\System32\\whoami.exe';

function ran(over: Partial<ChildResult> = {}): ChildResult {
  return {
    ok: true,
    code: 0,
    stdout: groups('8192'),
    stderr: '',
    error: null,
    truncated: false,
    durationMs: 1,
    ...over,
  };
}

function scripted(result: ChildResult, over: ElevationDeps = {}): { deps: ElevationDeps; specs: ChildSpec[] } {
  const specs: ChildSpec[] = [];
  return {
    specs,
    deps: {
      platform: 'win32',
      resolve: () => Promise.resolve(WHOAMI),
      exec: (spec) => {
        specs.push(spec);
        return Promise.resolve(result);
      },
      ...over,
    },
  };
}

describe('integrityLevelOf', () => {
  it.each([
    ['High', '12288', 12_288],
    ['Medium', '8192', 8192],
    ['Low', '4096', 4096],
    ['System', '16384', 16_384],
  ])('reads the %s level from the SID', (_name, rid, level) => {
    expect(integrityLevelOf(groups(rid))).toBe(level);
  });

  it('reads the SID whatever the names around it say: they are localised and never read', () => {
    expect(integrityLevelOf(groups('12288', 'Etiquette obligatoire\\Niveau eleve'))).toBe(12_288);
    expect(integrityLevelOf(groups('8192', '?????????? ?????\\????????? ????????'))).toBe(8192);
    expect(integrityLevelOf('before (S-1-16-8448), after')).toBe(8448);
  });

  it('takes the highest of several', () => {
    expect(integrityLevelOf(`${groups('4096')}${groups('12288')}${groups('8192')}`)).toBe(12_288);
  });

  it.each([
    '',
    'garbage',
    'S-1-16-',
    'S-1-16-x',
    'S-1-1-0 S-1-5-32-545',
    'XS-1-16-12288',
    'S-1-16-12288x',
    'S-1-16-999999999999999999',
  ])('gives null for %j', (text) => {
    expect(integrityLevelOf(text)).toBeNull();
  });
});

describe('probeElevation', () => {
  it.each([
    ['12288', 'elevated'],
    ['16384', 'elevated'],
    ['8448', 'standard'],
    ['8192', 'standard'],
    ['4096', 'standard'],
  ])('the level %s is %s', async (rid, verdict) => {
    expect(await probeElevation(scripted(ran({ stdout: groups(rid) })).deps)).toBe(verdict);
  });

  it('runs one constant program with a fixed argument list, a 5 s timeout and a 64 KiB cap', async () => {
    const { deps, specs } = scripted(ran());
    await probeElevation(deps);
    expect(specs).toEqual([
      {
        kind: 'icacls',
        file: WHOAMI,
        args: ['/groups'],
        timeoutMs: 5000,
        maxOutputBytes: 64 * 1024,
        encoding: 'latin1',
      },
    ]);
  });

  it.each([
    ['a non-zero exit', ran({ ok: false, code: 1, error: 'NONZERO_EXIT', stdout: groups('12288') })],
    ['a timeout', ran({ ok: false, code: null, error: 'TIMEOUT', stdout: '' })],
    ['a huge output', ran({ ok: false, code: null, error: 'OUTPUT_LIMIT', truncated: true, stdout: groups('12288') })],
    ['a truncated output', ran({ truncated: true, stdout: groups('12288') })],
    ['no integrity line', ran({ stdout: 'Everyone S-1-1-0' })],
  ])('%s is unknown', async (_what, result) => {
    expect(await probeElevation(scripted(result).deps)).toBe('unknown');
  });

  it('a missing program is unknown and nothing is run', async () => {
    const { deps, specs } = scripted(ran(), { resolve: () => Promise.resolve(null) });
    expect(await probeElevation(deps)).toBe('unknown');
    expect(specs).toEqual([]);
  });

  it('a throw of the resolver or of the run is unknown', async () => {
    const boom = (): Promise<never> => Promise.reject(new Error('scripted'));
    expect(await probeElevation(scripted(ran(), { resolve: boom }).deps)).toBe('unknown');
    expect(await probeElevation(scripted(ran(), { exec: boom }).deps)).toBe('unknown');
  });

  it.each(['linux', 'darwin', 'other'] as const)('spawns nothing on %s', async (platform) => {
    const unreachable = (): never => {
      throw new Error('nothing may run off Windows');
    };
    expect(await probeElevation({ platform, resolve: unreachable, exec: unreachable })).toBe('not-windows');
  });
});

describe('elevationProbeOf', () => {
  const elevated = () => Promise.resolve('elevated' as const);

  it('a test process (MCS_TEST=1) is answered unknown, so no test depends on the runner', async () => {
    expect(await elevationProbeOf({ MCS_TEST: '1' }, elevated)()).toBe('unknown');
  });

  it('any other process asks the probe', async () => {
    expect(await elevationProbeOf({}, elevated)()).toBe('elevated');
    expect(await elevationProbeOf({ MCS_TEST: '0' }, elevated)()).toBe('elevated');
  });
});
