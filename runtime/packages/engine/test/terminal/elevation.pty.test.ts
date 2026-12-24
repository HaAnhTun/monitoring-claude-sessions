// The elevation probe against the real `whoami.exe` of this machine (ADR 0114; TC-SPN-04). Every other test of the probe and of
// the refusal of an elevated start scripts the program, so this one proves that the real one can be found, run and read: a
// process of this machine is `standard` or `elevated`, and `unknown` (which never blocks a start) would mean the probe is blind.
// It passes on both, so it does not depend on the shell that runs the tests. Windows only.
import { describePtyTests, scaled } from '@mcs/testkit';
import { expect, it } from 'vitest';

import { probeElevation } from '../../src/platform/elevation.ts';

describePtyTests('TC-SPN-04 the elevation probe over the real whoami', () => {
  it(
    'can tell whether this process runs elevated: standard or elevated, never unknown',
    async () => {
      expect(['standard', 'elevated']).toContain(await probeElevation());
    },
    scaled(30_000),
  );
});
