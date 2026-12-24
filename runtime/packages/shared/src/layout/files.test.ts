import { describe, expect, it } from 'vitest';

import { DEFAULT_LAYOUT } from './builtin.ts';
import { ActivePointerSchema, CustomizeSettingsSchema, ProposalSchema, RevisionSchema } from './files.ts';
import { makeFinding } from './findings.ts';
import { ASSUMPTIONS_MAX, REQUEST_MAX_CHARS } from './limits.ts';

const hash = `sha256:${'0'.repeat(64)}`;
const at = '2026-01-01T00:00:00.000Z';

const active = { schema: 'caw.active/1', layout: 'default', hash, seq: 0, appliedAt: at, by: 'ui' };
const revision = {
  schema: 'caw.revision/1',
  seq: 1,
  layout: 'default',
  hash,
  kind: 'ops',
  by: 'ui',
  at,
  doc: DEFAULT_LAYOUT,
};
const proposal = {
  schema: 'caw.proposal/1',
  id: 'p-0000abcd',
  status: 'pending',
  source: 'agent',
  createdAt: at,
  expiresAt: '2026-01-02T00:00:00.000Z',
  base: { id: 'default', hash },
  ops: [{ op: 'hide', panel: 'projects' }],
  doc: null,
  candidateHash: hash,
  changes: [{ kind: 'hidden', panel: 'projects' }],
  findings: [makeFinding('panel_unplaced', '/panels/projects')],
  file: null,
};

describe('persistence schemas', () => {
  it('LAY-L1b parse their examples and fill the defaults', () => {
    expect(ActivePointerSchema.parse(active)).toEqual(active);
    expect(RevisionSchema.parse({ ...revision, kind: 'rollback', rollbackOf: 1 }).rollbackOf).toBe(1);
    expect(CustomizeSettingsSchema.parse({ schema: 'caw.customize/1' })).toEqual({
      schema: 'caw.customize/1',
      enabled: false,
    });
    expect(ProposalSchema.parse(proposal)).toEqual({ ...proposal, request: '', assumptions: [], permissions: [] });
  });

  it('LAY-L1b refuse an unknown key', () => {
    expect(ActivePointerSchema.safeParse({ ...active, session: 'a' }).success).toBe(false);
    expect(RevisionSchema.safeParse({ ...revision, note: 'a' }).success).toBe(false);
    expect(CustomizeSettingsSchema.safeParse({ schema: 'caw.customize/1', cliApply: true }).success).toBe(false);
    expect(ProposalSchema.safeParse({ ...proposal, kind: 'layout' }).success).toBe(false);
    expect(ProposalSchema.safeParse({ ...proposal, base: { id: 'default', hash, path: 'x' } }).success).toBe(false);
  });

  it('LAY-L1b refuse a bad status, source, time and hash', () => {
    expect(ProposalSchema.safeParse({ ...proposal, status: 'amended' }).success).toBe(false);
    for (const source of ['agent', 'disk', 'person']) {
      expect(ProposalSchema.safeParse({ ...proposal, source }).success).toBe(true);
    }
    expect(ProposalSchema.safeParse({ ...proposal, source: 'cli' }).success).toBe(false);
    expect(ActivePointerSchema.safeParse({ ...active, appliedAt: '2026-02-31T00:00:00.000Z' }).success).toBe(false);
    expect(ActivePointerSchema.safeParse({ ...active, hash: 'sha256:abc' }).success).toBe(false);
    expect(RevisionSchema.safeParse({ ...revision, seq: 0 }).success).toBe(false);
  });

  it('LAY-L1b bound the text of a proposal and keep it safe', () => {
    const long = 'a'.repeat(REQUEST_MAX_CHARS + 1);
    expect(ProposalSchema.safeParse({ ...proposal, request: long }).success).toBe(false);
    expect(ProposalSchema.safeParse({ ...proposal, request: `a${String.fromCodePoint(0x200b)}` }).success).toBe(false);
    const many = Array.from({ length: ASSUMPTIONS_MAX + 1 }, () => 'a');
    expect(ProposalSchema.safeParse({ ...proposal, assumptions: many }).success).toBe(false);
  });

  it('LAY-L1b name a layout file, never a path', () => {
    const file = (name: string): boolean =>
      ProposalSchema.safeParse({ ...proposal, source: 'disk', file: { name, bytesHash: hash } }).success;
    expect(file('four-agents.json')).toBe(true);
    for (const name of ['../x.json', 'a/b.json', 'C:\\a.json', 'a.txt', '']) expect(file(name), name).toBe(false);
  });
});
