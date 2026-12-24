// The test side of `_probe.mjs`: the environment that preloads it into a process (and into every Node process that one
// starts with its environment), and the records it left.
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const PRELOAD = pathToFileURL(fileURLToPath(new URL('./_probe.mjs', import.meta.url))).href;

export interface ProbeRecord {
  readonly pid: number;
  /** The file name of the script of the process: `main.js` of the CLI, `main.js` of the server, `mcs-hook.mjs`. */
  readonly who: string;
  /** The arguments after the script. */
  readonly words: readonly string[];
  readonly op: 'loaded' | 'open' | 'write' | 'connect' | 'listen' | 'lookup' | 'spawn';
  readonly target: string;
}

/** Merge into the environment of a process to record what it does in `file`. */
export function probeEnv(file: string): Record<string, string> {
  return { NODE_OPTIONS: `--import ${PRELOAD}`, SEC_PROBE_FILE: file };
}

export function readProbe(file: string): ProbeRecord[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as ProbeRecord);
}
