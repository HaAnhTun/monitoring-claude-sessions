// An opt-in probe of the security audit (CAW-130, row AUD-23 of docs/design/layout-security-audit.md): a weakness whose fix
// needs a decision of the owner. It fails today. Run it with `AUDIT_PROBES=1`; without that it is reported as skipped. When
// the fix is decided, the probe moves into `adversarial.test.ts` as its regression test.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, useTempDirs } from '@mcs/testkit';
import { BUILTIN_PANELS, catalogueFromDefinitions } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { resolveWorkspace } from '../workspace/paths.ts';
import { openCustomizeStore } from './index.ts';

const temp = useTempDirs();
const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
/** The files of `proposals/` the store reads at most. */
const READ_AT_MOST = 200;

describe.skipIf(process.env['AUDIT_PROBES'] !== '1')('AUD opt-in probes (set AUDIT_PROBES=1)', () => {
  it('AUD-23 shows a waiting proposal although 200 unusable files sort before it', async () => {
    const root = path.join(temp('customize-probe').path, 'instances');
    mkdirSync(path.join(root, 'user'), { recursive: true });
    const ws = resolveWorkspace(root, 'user');
    const clock = new FakeClock(FIXTURE_EPOCH_MS);
    const store = openCustomizeStore({ ws, clock, catalogue: () => catalogue });
    await store.load();
    const proposals = path.join(ws.dir, 'customize', 'proposals');
    mkdirSync(proposals, { recursive: true });
    for (let i = 0; i < READ_AT_MOST; i += 1) {
      writeFileSync(path.join(proposals, `p-0000${String(i).padStart(4, '0')}.json`), '{}');
    }
    const staged = await store.propose({ source: 'agent', ops: [{ op: 'hide', panel: 'projects' }] });
    expect(store.proposals().map((one) => one.id)).toContain(staged.proposal?.id);
  });
});
