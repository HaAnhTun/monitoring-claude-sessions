// Spike C (CAW-77, ADR 0110, docs/design/spike-results.md): which bytes make a new line in the input box of the real `claude`
// on ConPTY: ESC CR (what CAW sends for Shift+Enter), LF, or a backslash and then CR. Opt-in, never in CI; no vitest project
// includes this file. It needs the local stand-in API, which shows what was submitted; spike-b-prompt.live.test.ts says how to run.
import { waitFor } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { reportSpike, withRealClaude, type RealClaude } from '../support/real-claude.ts';

const CANDIDATES = [
  { key: 'escCr', bytes: '\u001B\r' },
  { key: 'lineFeed', bytes: '\n' },
  { key: 'backslashCr', bytes: '\\\r' },
  // The control: a plain CR must submit what was typed, so that a "new line" answer above means something.
  { key: 'plainCr', bytes: '\r' },
] as const;

function received(claude: RealClaude, marker: string): string | null {
  const texts = claude.stub?.turns().flatMap((turn) => turn.texts) ?? [];
  return texts.find((text) => text.includes(marker)) ?? null;
}

describe.skipIf(process.env['CAW_REAL_CLAUDE'] !== '1')('spike C: the bytes of Shift+Enter in the real claude', () => {
  it('records for each candidate whether it adds a line without submitting', async () => {
    await withRealClaude(process.env, async (claude) => {
      expect(claude.stub, 'this probe needs the local stand-in API').not.toBeNull();
      if (claude.stub === null) return;
      const session = await claude.start();
      await session.ready();
      const results: Record<string, unknown> = {};
      for (const [index, candidate] of CANDIDATES.entries()) {
        const above = `above${String(index)}q`;
        const below = `below${String(index)}q`;
        // Not a paste: each word and each candidate sequence is written as its own unbracketed chunk, with a quiet between them.
        session.write(above);
        await session.quiet(400);
        session.write(candidate.bytes);
        await session.quiet(1000);
        const submittedAtTheKey = received(claude, above) !== null;
        session.write(below);
        await session.quiet(400);
        session.write('\r');
        await waitFor(() => received(claude, below) !== null, { timeoutMs: 15_000 }).catch(() => false);
        const text = received(claude, above);
        results[candidate.key] = {
          submittedAtTheKey,
          newLine: text?.trim() === `${above}\n${below}`,
          joined: text?.trim() === `${above}${below}`,
        };
        await session.reaches('idle', 20_000);
        await session.quiet(1000);
      }
      reportSpike('C', results);
      expect(results['plainCr']).toMatchObject({ submittedAtTheKey: true });
    });
  });
});
