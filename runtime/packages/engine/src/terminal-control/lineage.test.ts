// Which grant started which session (design 5.12). It outlives the grant: a session that a revoked grant started keeps running,
// and the audit of a person can still say where it came from.
import { describe, expect, it } from 'vitest';

import { createLineage } from './lineage.ts';

const BY = { grantId: 'g_0123456789ab', label: 'nightly' };

describe('TC-CTL-56 the lineage of the sessions that agent control started', () => {
  it('remembers the grant of a started session until the session ends', () => {
    const lineage = createLineage();
    lineage.record('shop-1', BY);
    expect(lineage.startedBy('shop-1')).toEqual(BY);
    expect(lineage.startedBy('shop-2')).toBeNull();
    lineage.forget('shop-1');
    expect(lineage.startedBy('shop-1')).toBeNull();
  });
});
