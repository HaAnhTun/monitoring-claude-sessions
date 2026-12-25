// `init` cut short (05 4.9 `partial-init`, 01 4.12): a workspace is built in a staging folder and moved into place with one
// rename, so a hard kill after `task.json` and before `instance.json` leaves no half workspace, only the staging folder; a
// rerun completes. A workspace that does hold `task.json` without `instance.json` (made before 4.0, or whose adoption was
// killed) is named by `doctor` and completed by a rerun, which changes nothing else.
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import { CLI_NAME } from '@mcs/shared';
import { initWorkspace, opsDoctor } from '@mcs/engine';
import { buildRepo, hermeticEnv, useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { opContext, runKilled } from './_conversion.ts';

const makeTemp = useTempDirs();
const SLUG = 'demo';
const FILES = ['task.json', 'config.json', 'README.md', 'instance.json', 'audit/changes.md'];

interface Repo {
  readonly root: string;
  readonly repo: string;
  readonly env: Record<string, string>;
  /** The tasks root. */
  readonly tasks: string;
  readonly ws: string;
}

function repository(): Repo {
  const root = makeTemp('res-init').path;
  const { repo } = buildRepo(path.join(root, 'repo'));
  const tasks = path.join(repo, '.claude', 'monitor', 'tasks');
  return { root, repo, env: hermeticEnv(root), tasks, ws: path.join(tasks, SLUG) };
}

const init = (r: Repo, later = 0) =>
  initWorkspace({ repo: r.repo, name: SLUG, clock: { now: () => Date.now() + later } });

const bytesOf = (ws: string, names: readonly string[]): string[] =>
  names.map((name) => readFileSync(path.join(ws, name), 'utf8'));

async function instanceCheck(r: Repo): Promise<{ ok: boolean; detail: string; fix?: string | undefined }> {
  const report = await opsDoctor.run(opContext(r.repo, r.env), { task: SLUG, only: ['instance.identity'] });
  const [check] = report.checks;
  if (check === undefined) throw new Error('the doctor ran no check');
  return check;
}

const stagingFolders = (r: Repo): string[] => readdirSync(r.tasks).filter((name) => name.startsWith('.init-'));

describe('init killed after task.json and before instance.json', () => {
  it('leaves no workspace, a rerun makes a whole one, and the leftover goes once it is old', async () => {
    const r = repository();
    await runKilled(r.root, r.env, r.repo, { op: 'init', name: SLUG }, { rename: 'instance.json', when: 'before' });

    expect(existsSync(r.ws)).toBe(false);
    const [staging, ...others] = stagingFolders(r);
    expect(others).toEqual([]);
    expect(existsSync(path.join(r.tasks, staging ?? '', 'task.json'))).toBe(true);
    expect(existsSync(path.join(r.tasks, staging ?? '', 'instance.json'))).toBe(false);

    const rerun = await init(r);
    expect(rerun).toMatchObject({ created: true, adopted: false });
    for (const name of FILES) expect(existsSync(path.join(r.ws, name)), name).toBe(true);
    expect((await instanceCheck(r)).ok).toBe(true);
    expect(stagingFolders(r)).toEqual([staging]);

    // a later command removes it: its process is gone and it is older than any init that could still run
    await init(r, 11 * 60_000);
    expect(stagingFolders(r)).toEqual([]);
  }, 60_000);
});

describe('a workspace without instance.json', () => {
  it('doctor names the missing file and a rerun completes it, once, touching nothing else', async () => {
    const r = repository();
    await init(r);
    rmSync(path.join(r.ws, 'instance.json'));
    const others = FILES.filter((name) => name !== 'instance.json');
    const before = bytesOf(r.ws, others);

    const broken = await instanceCheck(r);
    expect(broken.ok).toBe(false);
    expect(broken.detail).toContain('no instance.json');
    expect(broken.fix).toBe(`${CLI_NAME} init --slug ${SLUG}`);

    const rerun = await init(r);
    expect(rerun).toMatchObject({ created: false, adopted: true });
    expect(bytesOf(r.ws, ['task.json', 'config.json', 'README.md'])).toEqual(before.slice(0, 3));
    expect((await instanceCheck(r)).ok).toBe(true);

    const completed = bytesOf(r.ws, FILES);
    const third = await init(r);
    expect(third).toMatchObject({ created: false, adopted: false });
    expect(third.instance.instanceId).toBe(rerun.instance.instanceId);
    expect(bytesOf(r.ws, FILES)).toEqual(completed);
  }, 60_000);

  it.each(['before', 'after'] as const)(
    'an adoption killed just %s its instance.json is in place is completed by the next run',
    async (when) => {
      const r = repository();
      await init(r);
      rmSync(path.join(r.ws, 'instance.json'));

      await runKilled(r.root, r.env, r.repo, { op: 'init', name: SLUG }, { rename: 'instance.json', when });
      expect(existsSync(path.join(r.ws, 'instance.json'))).toBe(when === 'after');

      const rerun = await init(r);
      expect(rerun).toMatchObject({ created: false, adopted: when === 'before' });
      expect((await instanceCheck(r)).ok).toBe(true);
    },
    60_000,
  );
});
