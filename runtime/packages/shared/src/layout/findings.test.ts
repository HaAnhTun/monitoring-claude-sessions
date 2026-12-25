import { describe, expect, it } from 'vitest';

import {
  FINDING_CODE_NAMES,
  FindingSchema,
  describeFindingCodes,
  jsonPointer,
  makeFinding,
  sortFindings,
} from './findings.ts';

const LAYOUT_CODES = [
  // text and schema
  'layout_syntax',
  'layout_too_large',
  'layout_schema',
  'field_unknown',
  'schema_unknown',
  'schema_newer',
  'id_invalid',
  'id_mismatch',
  'notes_too_large',
  'json_too_deep',
  'config_too_large',
  // structure
  'panel_ref_missing',
  'panel_id_duplicate',
  'panel_unplaced',
  'panel_limit',
  'layout_depth',
  'tabs_active_invalid',
  'size_invalid',
  'size_below_min',
  'root_empty',
  // catalogue
  'panel_type_unknown',
  'panel_type_unavailable',
  'config_invalid',
  'instances_single',
  'terminals_visible_limit',
  'terminal_bind_duplicate',
  'slot_duplicate',
  'min_width_overflow',
  'no_session_entry',
  'i18n_missing',
  'source_unknown',
  // data panels
  'collection_unknown',
  'query_key_not_allowed',
  'query_invalid',
  'field_excluded',
  'render_mismatch',
  'link_invalid',
  'agg_invalid',
  'view_invalid',
  'findings_truncated',
  // operations and pipeline
  'op_invalid',
  'op_target_missing',
  'op_target_parked',
  'op_id_taken',
  'op_last_panel',
  'op_position_invalid',
  'op_size_no_slot',
  'layout_stale',
  'proposal_stale',
  'layout_exists',
];

describe('findings', () => {
  it('LAY-L1a has a closed table with every layout code and no mod code', () => {
    expect([...FINDING_CODE_NAMES].sort()).toEqual([...LAYOUT_CODES].sort());
    const names: readonly string[] = FINDING_CODE_NAMES;
    expect(names.filter((code) => code.startsWith('mod_') || code === 'permission_mismatch')).toEqual([]);
    const described = describeFindingCodes();
    expect(described.map((d) => d.code)).toEqual([...FINDING_CODE_NAMES]);
    for (const entry of described) expect(entry.meaning.length, entry.code).toBeGreaterThan(10);
    const severity = new Map(described.map((d) => [d.code, d.severity]));
    expect(severity.get('panel_unplaced')).toBe('info');
    expect(severity.get('i18n_missing')).toBe('info');
    expect(severity.get('size_below_min')).toBe('warning');
    expect(severity.get('panel_type_unavailable')).toBe('warning');
    expect(severity.get('no_session_entry')).toBe('warning');
    expect(severity.get('min_width_overflow')).toBe('error');
  });

  it('makes a finding from the table and keeps the message within 400 characters', () => {
    const plain = makeFinding('layout_depth', '/root');
    expect(FindingSchema.parse(plain)).toEqual(plain);
    expect(plain.severity).toBe('error');
    expect('hint' in plain || 'fix' in plain).toBe(false);
    const full = makeFinding('field_unknown', '/a', {
      message: 'm'.repeat(1_000),
      severity: 'warning',
      hint: { didYouMean: ['b'] },
      fix: [{ op: 'remove', path: '/a' }],
    });
    expect(full.message).toHaveLength(400);
    expect(FindingSchema.parse(full)).toEqual(full);
    expect(FindingSchema.safeParse({ ...plain, code: 'mod_invalid' }).success).toBe(false);
    expect(FindingSchema.safeParse({ ...plain, extra: 1 }).success).toBe(false);
    const nine = Array.from({ length: 9 }, () => ({ op: 'remove', path: '/a' }));
    expect(FindingSchema.safeParse({ ...plain, fix: nine }).success).toBe(false);
  });

  it('sorts errors first, then by path, then by code', () => {
    const sorted = sortFindings([
      makeFinding('panel_unplaced', '/panels/a'),
      makeFinding('size_below_min', '/root/b'),
      makeFinding('layout_depth', '/root/b'),
      makeFinding('field_unknown', '/a'),
      makeFinding('config_invalid', '/root/b'),
    ]);
    expect(sorted.map((f) => f.code)).toEqual([
      'field_unknown',
      'config_invalid',
      'layout_depth',
      'size_below_min',
      'panel_unplaced',
    ]);
  });

  it('writes a JSON Pointer with escapes', () => {
    expect(jsonPointer([])).toBe('');
    expect(jsonPointer(['a/b', '~c', 0])).toBe('/a~1b/~0c/0');
  });
});
