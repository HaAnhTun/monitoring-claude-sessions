// Whether this process runs elevated on Windows (ADR 0114). `whoami /groups` lists the mandatory integrity level of the token as a
// group whose SID is `S-1-16-<rid>`. The names around it are localised and are never read, and the output is neither kept nor
// logged. A probe that cannot tell answers `unknown`, which never blocks anything.
import { execFileText, resolveExecutable, type ChildResult, type ChildSpec } from './exec.ts';
import { hostPlatform, type HostPlatform } from './host.ts';

export type Elevation = 'elevated' | 'standard' | 'unknown' | 'not-windows';

/** Everything the probe touches; the real program by default. */
export interface ElevationDeps {
  readonly platform?: HostPlatform;
  readonly resolve?: () => Promise<string | null>;
  readonly exec?: (spec: ChildSpec) => Promise<ChildResult>;
}

/** The RID of the High level; System (16384) is above it, Medium (8192) and Low (4096) are below. */
const HIGH_INTEGRITY_RID = 12_288;
const WHOAMI_TIMEOUT_MS = 5000;
const WHOAMI_MAX_OUTPUT_BYTES = 64 * 1024;
const INTEGRITY_SID = /(?<![\w-])S-1-16-(\d{1,10})(?![\w-])/g;

/** The highest `S-1-16-<rid>` in the text, or null. */
export function integrityLevelOf(stdout: string): number | null {
  const levels = [...stdout.matchAll(INTEGRITY_SID)].map((match) => Number(match[1]));
  return levels.length === 0 ? null : Math.max(...levels);
}

/** Runs `whoami /groups` once on Windows, nothing elsewhere. Never throws. The argument list is fixed. */
export async function probeElevation(deps: ElevationDeps = {}): Promise<Elevation> {
  if ((deps.platform ?? hostPlatform) !== 'win32') return 'not-windows';
  try {
    const file = await (deps.resolve ?? (() => resolveExecutable('whoami')))();
    if (file === null) return 'unknown';
    const result = await (deps.exec ?? execFileText)({
      // The kind is a statistics bucket, not a permission: whoami reads the same Windows security data as icacls.
      kind: 'icacls',
      file,
      args: ['/groups'],
      timeoutMs: WHOAMI_TIMEOUT_MS,
      maxOutputBytes: WHOAMI_MAX_OUTPUT_BYTES,
      // Only ASCII digits are read, whatever the code page of the console.
      encoding: 'latin1',
    });
    if (!result.ok || result.truncated) return 'unknown';
    const level = integrityLevelOf(result.stdout);
    if (level === null) return 'unknown';
    return level >= HIGH_INTEGRITY_RID ? 'elevated' : 'standard';
  } catch {
    return 'unknown';
  }
}

/**
 * The probe of a command that has the environment `env`. In test mode (`MCS_TEST=1`) the answer is `unknown` and nothing is run,
 * so that no test depends on the integrity level of the machine that runs it.
 */
export function elevationProbeOf(
  env: Readonly<Record<string, string | undefined>>,
  probe: () => Promise<Elevation> = () => probeElevation(),
): () => Promise<Elevation> {
  return env['MCS_TEST'] === '1' ? () => Promise.resolve('unknown') : probe;
}
