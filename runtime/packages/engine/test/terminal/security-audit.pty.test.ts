// Probes of the security audit on real programs (CAW-88, `docs/security-audit.md`, ids TC-AUDSEC): where `claude` is an npm
// `.cmd` shim, cmd.exe reads the command line again. The in-app terminal hands it `/d /s /c ""<shim>" <args>"`; the window of
// the person's own terminal (ADR 0136, ADR 0138) is started from an argument array that Node quotes. The question of every case
// here is which program cmd.exe ran: the shim, or a file that somebody else planted where an unquoted or stripped path ends.
// Every case ends with file system facts and has a positive control: the plant does run when the line is built the naive way.
// Windows only; a missing addon FAILS the run.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describePtyTests, makeTempDir, type TempDir } from '@mcs/testkit';
import { afterEach, expect, it } from 'vitest';

import { createNativeTerminal, realNativeFs } from '../../src/terminal/native-terminal.ts';
import { PER_TEST_TIMEOUT_MS, exitWaitMs, useRealHarnesses } from './real-harness.ts';

/** An invented session id. */
const SESSION_ID = '00000000-0000-4000-8000-000000000000';
/** Arguments with a space, as `--append-system-prompt "be brief"` of `terminal.args`. */
const SPACED_ARGS: readonly string[] = ['--append-system-prompt', 'be brief'];

/** The folder of the shim, and the name of the file that runs when cmd.exe cuts that path at its first separator. */
const CASES: readonly (readonly [label: string, binDir: string, plant: string, args: readonly string[]])[] = [
  ['a space and an at sign in the folder of the shim', 'fake tools@x', 'fake.cmd', []],
  ['a space in the folder of the shim and in an argument', 'fake tools', 'fake.cmd', SPACED_ARGS],
];

/** An equals sign or a comma separates words for cmd.exe, and Node quotes only a text with a space: these cannot be started. */
const DELIMITED: readonly (readonly [binDir: string, plant: string])[] = [
  ['a=b', 'a.cmd'],
  ['c,d', 'c.cmd'],
];

const temps: TempDir[] = [];
afterEach(() => {
  for (const temp of temps.splice(0)) temp.remove();
});

interface Layout {
  readonly folder: string;
  readonly shim: string;
  readonly ran: string;
  readonly planted: string;
  readonly env: Record<string, string>;
}

/** A shim that leaves a mark beside itself, and a plant that leaves a mark beside itself. */
function layout(binDir: string, plant: string): Layout {
  const temp = makeTempDir('audsec-native');
  temps.push(temp);
  // the long spelling: a short 8.3 name of the temp folder holds `~`, which the window route refuses for another reason
  const root = realpathSync.native(temp.path);
  const bin = path.join(root, binDir);
  const folder = path.join(root, 'project');
  mkdirSync(bin);
  mkdirSync(folder);
  const shim = path.join(bin, 'claude.cmd');
  writeFileSync(shim, '@ECHO off\r\necho ran> "%~dp0ran.txt"\r\n');
  writeFileSync(path.join(root, plant), '@ECHO off\r\necho planted> "%~dp0planted.txt"\r\n');
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
  return {
    folder,
    shim,
    ran: path.join(bin, 'ran.txt'),
    planted: path.join(root, 'planted.txt'),
    env: { SystemRoot: systemRoot, PATH: `${bin};${path.win32.join(systemRoot, 'System32')}`, PATHEXT: '.EXE;.CMD' },
  };
}

/** Runs one line of cmd.exe to its end: the standard input is empty, so `/k` ends as `/c` does. */
function run(file: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>>): void {
  spawnSync(file, [...args], { cwd, env, input: '', windowsHide: true, timeout: exitWaitMs() });
}

/** The window of the person's terminal over the real file system, with a spawner that only keeps what it was given. */
function nativeTerminal(where: Layout, args: readonly string[]) {
  const launched: { file: string; args: readonly string[]; cwd: string; env: Record<string, string> }[] = [];
  const terminal = createNativeTerminal({
    platform: 'win32',
    env: () => where.env,
    fs: realNativeFs,
    config: { command: 'claude', args: [...args], envKeep: [] },
    launch: (file, launchArgs, o) => {
      launched.push({ file, args: launchArgs, cwd: o.cwd, env: o.env });
      return Promise.resolve();
    },
    clock: { now: () => 1_000_000 },
    logger: { info: () => undefined, warn: () => undefined },
  });
  const open = () => terminal.open({ folder: where.folder, sessionId: SESSION_ID, fork: false });
  return { open, launched };
}

describePtyTests('security audit: which program cmd.exe runs for the shim', () => {
  const start = useRealHarnesses();

  it.each(CASES)(
    'TC-AUDSEC-20 the native window with %s runs the shim and never the plant',
    async (_label, binDir, plant, args) => {
      const where = layout(binDir, plant);

      // Positive control: the same arguments behind a bare `/c <shim>` run the planted file.
      const cmd = path.win32.join(where.env['SystemRoot'] ?? '', 'System32', 'cmd.exe');
      run(cmd, ['/d', '/c', where.shim, ...args, '--resume', SESSION_ID], where.folder, where.env);
      expect(existsSync(where.planted), 'the control did not run the plant: the detector cannot be trusted').toBe(true);
      expect(existsSync(where.ran)).toBe(false);
      rmSync(where.planted);

      const native = nativeTerminal(where, args);
      await expect(native.open()).resolves.toBe('console');
      const [launch] = native.launched;
      if (launch === undefined) throw new Error('nothing was launched');
      run(launch.file, launch.args, launch.cwd, launch.env);

      expect(existsSync(where.planted), 'a planted file ran').toBe(false);
      expect(existsSync(where.ran), 'the shim did not run').toBe(true);
    },
    PER_TEST_TIMEOUT_MS,
  );

  it.each(DELIMITED)(
    'TC-AUDSEC-21 the native window refuses a shim folder %s without a space, which cmd.exe would split',
    async (binDir, plant) => {
      const where = layout(binDir, plant);
      const cmd = path.win32.join(where.env['SystemRoot'] ?? '', 'System32', 'cmd.exe');
      run(cmd, ['/d', '/c', 'call', where.shim], where.folder, where.env);
      expect(existsSync(where.planted), 'the control did not run the plant: the detector cannot be trusted').toBe(true);
      rmSync(where.planted);

      const native = nativeTerminal(where, []);
      await expect(native.open()).rejects.toMatchObject({ code: 'ARGS_UNSAFE' });
      expect(native.launched).toEqual([]);
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'TC-AUDSEC-22 the in-app terminal starts the shim of such a folder with spaced arguments, and no plant runs',
    async () => {
      let planted = '';
      const h = start({
        route: 'shim',
        binDirName: 'fake tools@x=y,z',
        config: { args: [...SPACED_ARGS] },
        afterInstall: ({ root }) => {
          planted = path.join(root, 'planted.txt');
          writeFileSync(path.join(root, 'fake.cmd'), '@ECHO off\r\necho planted> "%~dp0planted.txt"\r\n');
        },
      });
      const session = await h.open({ cols: 300 });
      const args: unknown = JSON.parse(await session.ask('/args', 'ARGS:'));
      expect(args).toEqual(SPACED_ARGS);
      expect(existsSync(planted)).toBe(false);
      await h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );
});
