// The folders of a grant (design 5.12): where a session may be started. Containment is decided on the real path, at a folder
// boundary and with the case rule of the platform; a link that leads out of the granted folder is outside it.
import { describe, expect, it } from 'vitest';

import { createFolderPort, folderLabel, isInsideFolder, resolveSpawnFolder } from './folder-scope.ts';

const same = (folder: string): Promise<string | null> => Promise.resolve(folder);
const resolve = (requested: string | undefined, roots: readonly string[], realpath = same): Promise<string> =>
  resolveSpawnFolder({ requested, roots, platform: 'win32', realpath });

describe('TC-CTL-55 the folder scope of a grant', () => {
  it('a folder is inside a root when it is the root or below it, at a separator boundary and in any case', () => {
    expect(isInsideFolder('D:\\shop', 'D:\\shop', 'win32')).toBe(true);
    expect(isInsideFolder('d:/SHOP/api', 'D:\\shop', 'win32')).toBe(true);
    expect(isInsideFolder('D:\\shop2', 'D:\\shop', 'win32')).toBe(false);
    expect(isInsideFolder('D:\\shop\\..\\other', 'D:\\shop', 'win32')).toBe(false);
    expect(isInsideFolder('D:\\shop', 'D:\\', 'win32')).toBe(true);
    expect(isInsideFolder('E:\\shop', 'D:\\', 'win32')).toBe(false);
    expect(isInsideFolder('/srv/app/x', '/srv/app', 'linux')).toBe(true);
    expect(isInsideFolder('/srv/App/x', '/srv/app', 'linux')).toBe(false);
    expect(isInsideFolder('/srv', '/', 'linux')).toBe(true);
  });

  it('takes the folder of the request, or the only granted root, in its real spelling', async () => {
    await expect(resolve('d:/shop/api', ['D:\\shop'])).resolves.toBe('D:\\shop\\api');
    await expect(resolve(undefined, ['D:\\shop'])).resolves.toBe('D:\\shop');
    await expect(resolve('D:\\shop\\alias', ['D:\\shop'], () => Promise.resolve('D:\\shop\\real'))).resolves.toBe(
      'D:\\shop\\real',
    );
  });

  it('refuses a folder outside the grant, also one that a link leads out of it', async () => {
    await expect(resolve('D:\\shop2', ['D:\\shop'])).rejects.toMatchObject({ code: 'grant_scope' });
    await expect(resolve('D:\\shop\\link', ['D:\\shop'], () => Promise.resolve('E:\\secret'))).rejects.toMatchObject({
      code: 'grant_scope',
    });
    await expect(resolve('D:\\shop', [])).rejects.toMatchObject({ code: 'grant_scope' });
  });

  it('refuses what is no folder: a relative or a UNC path, a path that does not resolve, no choice between two roots', async () => {
    for (const requested of ['shop', '\\\\host\\share', 'D:\\shop\\NUL']) {
      await expect(resolve(requested, ['D:\\shop']), requested).rejects.toMatchObject({ code: 'FOLDER_INVALID' });
    }
    await expect(resolve('D:\\shop\\gone', ['D:\\shop'], () => Promise.resolve(null))).rejects.toMatchObject({
      code: 'FOLDER_INVALID',
    });
    // a real path that is a share is not a working folder
    await expect(
      resolve('D:\\shop\\x', ['D:\\shop'], () => Promise.resolve('\\\\host\\share\\x')),
    ).rejects.toMatchObject({ code: 'FOLDER_INVALID' });
    await expect(resolve(undefined, ['D:\\shop', 'D:\\blog'])).rejects.toMatchObject({ code: 'FOLDER_INVALID' });
  });

  it('shows one segment of a folder, never a path', () => {
    expect(folderLabel('D:\\work\\shop')).toBe('shop');
    expect(folderLabel('/srv/app')).toBe('app');
    expect(folderLabel('D:\\')).toBe('D');
    expect(folderLabel('/')).toBe('root');
    expect(Array.from(folderLabel(`D:\\${'x'.repeat(200)}`))).toHaveLength(64);
  });

  it('finds the path of a project key in the folder list, or nothing', async () => {
    const port = createFolderPort({
      list: () =>
        Promise.resolve({
          folders: [
            { key: 'd--shop', path: 'D:\\shop' },
            { key: 'd--none', path: null },
          ],
        } as never),
    });
    await expect(port.find('d--shop')).resolves.toBe('D:\\shop');
    await expect(port.find('d--none')).resolves.toBeNull();
    await expect(port.find('d--unknown')).resolves.toBeNull();
  });
});
