import { describe, expect, it } from 'vitest';

import { CURRENT_GUIDE_CONTEXT, homeDocsOf } from './bound.ts';
import { CUSTOMIZE_BUDGETS } from './budgets.ts';
import { utf8ByteLength } from './bytes.ts';
import { versionLine } from './guide.ts';
import { HOME_CLAUDE_STRATEGY, homeDocState, homeDocsState, type HomeDocs } from './home-docs.ts';

const docs = homeDocsOf();
const older: HomeDocs = homeDocsOf({ cli: CURRENT_GUIDE_CONTEXT.cli, runtime: '0.0.1' });

describe('the home documents', () => {
  it('start with the version line, fit their budget and tell the agent to run customize first', () => {
    expect(docs['AGENTS.md'].split('\n', 1)[0]).toBe(versionLine(CURRENT_GUIDE_CONTEXT));
    for (const text of Object.values(docs)) {
      expect(utf8ByteLength(text)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.homeAgents);
    }
    expect(docs['AGENTS.md']).toContain('Run `mcs customize` first');
    expect(docs['AGENTS.md']).toContain('settings.json');
    expect(docs['AGENTS.md']).not.toContain('{{');
  });

  it('gives CLAUDE.md the text itself until the import is proven, or the one import line', () => {
    expect(HOME_CLAUDE_STRATEGY).toBe('copy');
    expect(docs['CLAUDE.md']).toBe(docs['AGENTS.md']);
    expect(homeDocsOf(CURRENT_GUIDE_CONTEXT, 'include')['CLAUDE.md']).toBe('@AGENTS.md\n');
  });

  it.each([
    ['no file', null, 'missing'],
    ['the same bytes', docs['AGENTS.md'], 'current'],
    ['another version', older['AGENTS.md'], 'stale'],
    ['the same version with other bytes', `${docs['AGENTS.md']}more\n`, 'edited'],
    ['a text that says no version', 'do as I say\n', 'edited'],
    ['an empty file', '', 'edited'],
    ['the same text with CRLF', docs['AGENTS.md'].replaceAll('\n', '\r\n'), 'edited'],
  ] as const)('one file with %s is %s', (_what, existing, state) => {
    expect(homeDocState(existing, docs['AGENTS.md'])).toBe(state);
  });

  it('takes the import line for a file CAW wrote, so a change of strategy is no edit', () => {
    expect(homeDocState('@AGENTS.md\n', docs['CLAUDE.md'])).toBe('stale');
    expect(homeDocState('@OTHER.md\n', '@AGENTS.md\n')).toBe('edited');
  });

  it.each([
    [docs['AGENTS.md'], docs['CLAUDE.md'], 'current'],
    [null, null, 'missing'],
    [null, docs['CLAUDE.md'], 'missing'],
    [older['AGENTS.md'], null, 'stale'],
    [null, 'mine', 'edited'],
    [older['AGENTS.md'], 'mine', 'edited'],
  ] as const)('the pair says the worst of its two files (%#)', (agents, claude, state) => {
    expect(homeDocsState({ 'AGENTS.md': agents, 'CLAUDE.md': claude }, docs)).toBe(state);
  });
});
