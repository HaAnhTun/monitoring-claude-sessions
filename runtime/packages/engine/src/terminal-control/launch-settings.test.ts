import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { readHooksOff, readLaunchSettings, readSettingsMarks, type LaunchSettingsReport } from './launch-settings.ts';

const tempDir = useTempDirs();

type Scope = 'user' | 'project' | 'local';

function world() {
  const root = tempDir('launch-settings').path;
  const claudeHome = path.join(root, 'claude-home');
  const folder = path.join(root, 'project');
  mkdirSync(claudeHome, { recursive: true });
  mkdirSync(path.join(folder, '.claude'), { recursive: true });
  const fileOf: Record<Scope, string> = {
    user: path.join(claudeHome, 'settings.json'),
    project: path.join(folder, '.claude', 'settings.json'),
    local: path.join(folder, '.claude', 'settings.local.json'),
  };
  return {
    fileOf,
    put(scope: Scope, content: unknown): void {
      writeFileSync(fileOf[scope], typeof content === 'string' ? content : JSON.stringify(content));
    },
    read: (): Promise<LaunchSettingsReport> => readLaunchSettings({ claudeHome, folder }),
  };
}

const mode = (defaultMode: unknown) => ({ permissions: { defaultMode } });
const SCOPES = ['user', 'project', 'local'] as const;
const NOTHING: LaunchSettingsReport = { bypassLike: false, modeSet: false, findings: [] };

describe('TC-CTL-18 readLaunchSettings', () => {
  it('finds nothing when the files are absent, also when the folder does not exist', async () => {
    await expect(world().read()).resolves.toEqual(NOTHING);
    const root = tempDir('launch-settings').path;
    await expect(
      readLaunchSettings({ claudeHome: path.join(root, 'no'), folder: path.join(root, 'none') }),
    ).resolves.toEqual(NOTHING);
  });

  it.each(SCOPES)('reports each permissive default mode in the %s file', async (scope) => {
    for (const permissive of ['bypassPermissions', 'acceptEdits', 'auto']) {
      const w = world();
      w.put(scope, mode(permissive));
      await expect(w.read()).resolves.toEqual({
        bypassLike: true,
        modeSet: true,
        findings: [{ scope, issue: 'permissive_mode', mode: permissive }],
      });
    }
  });

  it.each(SCOPES)('leaves a mode that asks or refuses alone in the %s file', async (scope) => {
    for (const asking of ['default', 'manual', 'plan', 'dontAsk']) {
      const w = world();
      w.put(scope, mode(asking));
      await expect(w.read()).resolves.toEqual({ bypassLike: false, modeSet: true, findings: [] });
    }
  });

  it('counts a mode it does not know, and never repeats its text', async () => {
    const w = world();
    w.put('project', mode('canary-mode'));
    const report = await w.read();
    expect(report).toEqual({
      bypassLike: true,
      modeSet: true,
      findings: [{ scope: 'project', issue: 'permissive_mode', mode: 'other' }],
    });
    expect(JSON.stringify(report)).not.toContain('canary');
  });

  it('counts a permissive file beside a careful one: no precedence is guessed', async () => {
    const w = world();
    w.put('user', mode('bypassPermissions'));
    w.put('project', mode('manual'));
    w.put('local', mode('plan'));
    await expect(w.read()).resolves.toMatchObject({
      bypassLike: true,
      findings: [{ scope: 'user', mode: 'bypassPermissions' }],
    });
  });

  it('accepts settings that name no mode, an empty file and a byte order mark', async () => {
    for (const content of ['{}', '{"permissions":{}}', '{"model":"m","permissions":{"allow":[]}}', '', ' \n']) {
      const w = world();
      w.put('user', content);
      await expect(w.read(), content).resolves.toEqual(NOTHING);
    }
    const w = world();
    w.put('user', `\ufeff${JSON.stringify(mode('manual'))}`);
    await expect(w.read()).resolves.toEqual({ bypassLike: false, modeSet: true, findings: [] });
  });

  it.each([
    ['text that is not JSON', '{"permissions":'],
    ['a comment', '{} // no'],
    ['an array', '[]'],
    ['a number', '7'],
    ['null', 'null'],
    ['permissions that are not an object', '{"permissions":[]}'],
    ['permissions that are null', '{"permissions":null}'],
    ['a mode that is not text', '{"permissions":{"defaultMode":1}}'],
    ['a mode that is an object', '{"permissions":{"defaultMode":{}}}'],
    ['deeply nested text', `${'['.repeat(200_000)}${']'.repeat(200_000)}`],
    ['binary noise', '\u0000\u0001\u0002'],
  ])('cannot vouch for %s', async (_name, content) => {
    const w = world();
    w.put('project', content);
    await expect(w.read()).resolves.toEqual({
      bypassLike: true,
      modeSet: false,
      findings: [{ scope: 'project', issue: 'invalid' }],
    });
  });

  it('is not fooled by a __proto__ key', async () => {
    const w = world();
    w.put('user', '{"__proto__":{"permissions":{"defaultMode":"manual"}},"permissions":{"__proto__":{"x":1}}}');
    await expect(w.read()).resolves.toEqual(NOTHING);
  });

  it('cannot vouch for a file it cannot read: a folder in its place, or one over 1 MiB', async () => {
    const w = world();
    mkdirSync(w.fileOf.local);
    w.put('user', `{"x":"${'a'.repeat(1024 * 1024)}"}`);
    await expect(w.read()).resolves.toEqual({
      bypassLike: true,
      modeSet: false,
      findings: [
        { scope: 'user', issue: 'unreadable' },
        { scope: 'local', issue: 'unreadable' },
      ],
    });
  });

  it('cannot vouch for a file whose read fails', async () => {
    const report = await readLaunchSettings({
      claudeHome: 'D:\\home\\.claude',
      folder: 'D:\\work\\proj',
      readText: () => Promise.reject(Object.assign(new Error('EACCES: D:\\home'), { code: 'EACCES' })),
    });
    expect(report.bypassLike).toBe(true);
    expect(report.findings.map((finding) => finding.issue)).toEqual(['unreadable', 'unreadable', 'unreadable']);
    expect(JSON.stringify(report)).not.toContain('home');
  });

  it('writes nothing', async () => {
    const w = world();
    w.put('project', mode('auto'));
    const before = statSync(w.fileOf.project).mtimeMs;
    await w.read();
    expect(statSync(w.fileOf.project).mtimeMs).toBe(before);
    expect(existsSync(w.fileOf.user)).toBe(false);
    expect(existsSync(w.fileOf.local)).toBe(false);
  });
});

describe('TC-AUDSEC-44 readHooksOff', () => {
  const off = (files: Readonly<Record<string, string>>) =>
    readHooksOff({
      claudeHome: 'D:\\home\\.claude',
      folder: 'D:\\work\\proj',
      readText: (file) => {
        const user = file.startsWith('D:\\home') && path.basename(file) === 'settings.json';
        return Promise.resolve(files[user ? 'user' : path.basename(file)] ?? null);
      },
    });

  it('finds nothing for absent files and for settings that leave hooks on', async () => {
    await expect(off({})).resolves.toEqual([]);
    await expect(off({ user: '{"disableAllHooks":false}', 'settings.local.json': '' })).resolves.toEqual([]);
    await expect(off({ 'settings.json': '{"hooks":{}}' })).resolves.toEqual([]);
  });

  it.each([
    ['user', 'user'],
    ['settings.json', 'project'],
    ['settings.local.json', 'local'],
  ])('names the scope of the file %s that turns them off (%s)', async (file, scope) => {
    await expect(off({ [file]: '\uFEFF{"disableAllHooks":true}' })).resolves.toEqual([
      { scope, issue: 'hooks_disabled' },
    ]);
  });

  it('counts a value it does not know, and a file it cannot understand', async () => {
    await expect(off({ user: '{"disableAllHooks":"yes"}' })).resolves.toEqual([
      { scope: 'user', issue: 'hooks_disabled' },
    ]);
    await expect(off({ 'settings.json': 'not json', 'settings.local.json': '[]' })).resolves.toEqual([
      { scope: 'project', issue: 'invalid' },
      { scope: 'local', issue: 'invalid' },
    ]);
  });

  it('counts a file whose read fails, and holds no path', async () => {
    const found = await readHooksOff({
      claudeHome: 'D:\\home\\.claude',
      folder: 'D:\\work\\proj',
      readText: () => Promise.reject(Object.assign(new Error('EACCES: D:\\home'), { code: 'EACCES' })),
    });
    expect(found).toEqual([
      { scope: 'user', issue: 'unreadable' },
      { scope: 'project', issue: 'unreadable' },
      { scope: 'local', issue: 'unreadable' },
    ]);
  });
});

describe('TC-AUDSEC-39 readSettingsMarks', () => {
  const marks = async (readText: (file: string) => Promise<string | null>) =>
    Object.fromEntries(
      await readSettingsMarks({ claudeHome: 'D:\\home\\.claude', folder: 'D:\\work\\proj', readText }),
    );

  it('marks each of the four files by its text, and an absent one by nothing', async () => {
    const files = new Map<string, string>([['settings.local.json', '{"permissions":{"allow":["Bash"]}}']]);
    const read = (file: string) => Promise.resolve(files.get(path.basename(file)) ?? null);
    const before = await marks(read);
    expect(before).toMatchObject({ user: null, project: null, mcp: null });
    expect(before['local']).toMatch(/^[0-9a-f]{64}$/);
    expect(await marks(read)).toEqual(before);

    files.set('settings.local.json', '{"permissions":{"allow":["Bash","Write"]}}');
    files.set('.mcp.json', '{}');
    const after = await marks(read);
    expect(after['local']).not.toBe(before['local']);
    expect(after['mcp']).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(after)).not.toMatch(/Bash|work|home/);
  });

  it('says unreadable for a file whose read fails, and repeats nothing of the error', async () => {
    await expect(marks(() => Promise.reject(new Error('EACCES: D:\\home')))).resolves.toEqual({
      user: 'unreadable',
      project: 'unreadable',
      local: 'unreadable',
      mcp: 'unreadable',
    });
  });
});
