// The writer of the two documents of the customization folder (ADR 0128), for an agent that is started there. The folder
// is no trust boundary: whatever differs from what this version renders is written again, at the start of the user
// instance and on every tick of the store. Only a file that someone edited leaves a line in the audit. It never rejects
// and never holds up a boot. The files are read and replaced through the hardened access of the store, so nothing is ever
// written through a link.
import path from 'node:path';

import { HOME_DOC_NAMES, homeDocState, homeDocsOf, type HomeDocName, type HomeDocs } from '@mcs/shared/customize';
import type { Clock } from '@mcs/shared';

import { appendChange } from '../audit/writer.ts';
import type { Logger } from '../log/logger.ts';
import type { ErrorRing } from '../runtime/error-ring.ts';
import type { WorkspaceRef } from '../workspace/paths.ts';
import { createNodeCustomizeFs, type CustomizeFs } from './fs.ts';
import { customizePaths } from './paths.ts';

/** Far above the budget of a home document; a larger file is not one and is replaced. */
const READ_MAX_BYTES = 65_536;
const FAILED = 'customize_home_failed';

export interface HomeDocsWriterOptions {
  readonly ws: WorkspaceRef;
  readonly clock: Clock;
  /** Default: what this version renders. */
  readonly docs?: HomeDocs | undefined;
  readonly logger?: Pick<Logger, 'info' | 'warn'> | undefined;
  readonly errors?: Pick<ErrorRing, 'push'> | undefined;
  /** Tests replace single members. */
  readonly fs?: Partial<CustomizeFs> | undefined;
}

export interface HomeDocsWriter {
  /** Brings both files up to date; never rejects. Calls made while one runs share it. */
  ensure(): Promise<void>;
}

export function createHomeDocsWriter(options: HomeDocsWriterOptions): HomeDocsWriter {
  const { ws, clock, logger, errors } = options;
  const fs: CustomizeFs = { ...createNodeCustomizeFs(), ...options.fs };
  const docs = options.docs ?? homeDocsOf();
  const { dir } = customizePaths(ws);
  let running: Promise<void> | null = null;
  /** The failure was said and has not passed since. */
  let failing = false;

  /** The text of a file, `null` without one. A link or anything that is no document reads as an empty, edited one. */
  async function textOf(name: HomeDocName): Promise<string | null> {
    const found = await fs.read(path.join(dir, name), READ_MAX_BYTES);
    switch (found.kind) {
      case 'ok':
        return found.bytes.toString('utf8');
      case 'absent':
        return null;
      case 'changed':
        // swapped while it was read: the next call looks again
        throw new Error('changed while read');
      case 'link':
      case 'too_large':
      case 'unreadable':
        return '';
    }
  }

  function audit(names: readonly HomeDocName[]): Promise<void> {
    return appendChange(
      ws,
      {
        action: 'customize.tampered',
        summary: 'Restored the home documents after a change outside the app',
        reason: null,
        files: names.map((name) => `customize/${name}`),
        validation: '0 errors, 0 warnings',
        outcome: 'restored',
      },
      clock.now(),
    );
  }

  async function update(): Promise<void> {
    if ((await fs.dirState(dir)) === 'link') throw new Error('not a folder');
    const stale: { readonly name: HomeDocName; readonly edited: boolean }[] = [];
    for (const name of HOME_DOC_NAMES) {
      const state = homeDocState(await textOf(name), docs[name]);
      if (state !== 'current') stale.push({ name, edited: state === 'edited' });
    }
    const restored: HomeDocName[] = [];
    try {
      for (const { name, edited } of stale) {
        await fs.writeAtomic(path.join(dir, name), docs[name]);
        if (edited) restored.push(name);
      }
    } finally {
      // also when the second write failed: the edit of the first is gone and would never be said
      if (restored.length > 0) await audit(restored);
    }
  }

  async function attempt(): Promise<void> {
    try {
      await update();
      failing = false;
    } catch {
      if (failing) return;
      failing = true;
      // a code word only: the text of an error may hold a path
      logger?.warn(FAILED, { code: FAILED });
      errors?.push({ source: 'customize', code: FAILED, where: null, message: FAILED });
    }
  }

  return {
    ensure() {
      running ??= attempt().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
