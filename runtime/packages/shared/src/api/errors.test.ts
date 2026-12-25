import { describe, expect, it } from 'vitest';

import {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  ErrorCodeSchema,
  ErrorEnvelopeSchema,
  RESERVED_ERROR_CODES,
  TERMINAL_ERROR_CODES,
  type ErrorCode,
} from './errors.ts';

// 03 5.2 table, spelled out once more here on purpose: a drift in either place fails.
const TABLE: Record<number, string[]> = {
  400: [
    'prompt_invalid',
    'validation_failed',
    'param_repeated',
    'body_invalid_json',
    'cursor_invalid',
    'range_invalid',
    'range_too_large',
    'filter_requires_scope',
    'query_too_short',
    'folder_invalid',
    'layout_invalid',
  ],
  401: ['access_required', 'access_code_invalid', 'grant_required'],
  403: [
    'host_not_allowed',
    'origin_not_allowed',
    'cross_site_request',
    'csrf_rejected',
    'control_disabled',
    'grant_scope',
  ],
  404: [
    'route_not_found',
    'session_not_found',
    'agent_not_found',
    'event_not_found',
    'work_item_not_found',
    'alert_not_found',
    'panel_disabled',
    'probe_not_found',
    'completion_target_not_found',
    'terminal_not_found',
    'folder_not_found',
    'grant_not_found',
    'layout_not_found',
    'proposal_not_found',
  ],
  405: ['method_not_allowed'],
  409: [
    'instance_mismatch',
    'resume_unavailable',
    'picker_busy',
    'folder_limit',
    'session_busy',
    'session_blocked',
    'not_observable',
    'human_active',
    'session_replaced',
    'taken_over',
    'spawn_launch_unsafe',
    'layout_disabled',
    'layout_stale',
    'proposal_stale',
  ],
  410: ['transcript_gone'],
  413: ['payload_too_large'],
  414: ['uri_too_long'],
  415: ['unsupported_media_type'],
  426: ['upgrade_required'],
  429: ['search_busy', 'export_busy', 'access_rate_limited', 'terminal_limit', 'control_budget'],
  500: ['internal_error'],
  503: [
    'db_busy',
    'disk_full',
    'stream_limit',
    'shutting_down',
    'terminal_unavailable',
    'claude_not_found',
    'prompt_unverified',
    'layout_busy',
  ],
  504: ['prompt_stalled', 'interrupt_stalled'],
};

describe('ErrorCode catalogue (03 5.2, registry 7.1)', () => {
  it('has exactly the codes of the table, each with its HTTP status', () => {
    const expected = Object.entries(TABLE).flatMap(([status, codes]) => codes.map((c) => [c, Number(status)] as const));
    expect([...ERROR_CODES].sort()).toEqual(expected.map(([c]) => c).sort());
    for (const [code, status] of expected) {
      expect(ERROR_HTTP_STATUS[code as ErrorCode], code).toBe(status);
    }
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });

  it('are lowercase snake_case and never CLI-style upper case', () => {
    for (const code of ERROR_CODES) expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  it('TC-CTL-06 the 16 codes of agent control, each with its status (ADR 0116)', () => {
    const control: Record<string, number> = {
      control_disabled: 403,
      grant_required: 401,
      grant_scope: 403,
      control_budget: 429,
      prompt_invalid: 400,
      prompt_unverified: 503,
      session_busy: 409,
      session_blocked: 409,
      not_observable: 409,
      human_active: 409,
      prompt_stalled: 504,
      interrupt_stalled: 504,
      session_replaced: 409,
      taken_over: 409,
      spawn_launch_unsafe: 409,
      grant_not_found: 404,
    };
    expect(Object.keys(control)).toHaveLength(16);
    for (const [code, status] of Object.entries(control)) {
      expect(ERROR_CODES, code).toContain(code);
      expect(ERROR_HTTP_STATUS[code as ErrorCode], code).toBe(status);
    }
    // the consent flow is not built
    expect(ERROR_CODES).not.toContain('consent_not_found');
  });

  it('LAY-L2d the 7 codes of the layout routes, each with its status (ADR 0123)', () => {
    const layout: Record<string, number> = {
      layout_disabled: 409,
      layout_invalid: 400,
      layout_not_found: 404,
      layout_stale: 409,
      proposal_not_found: 404,
      proposal_stale: 409,
      layout_busy: 503,
    };
    expect(Object.keys(layout)).toHaveLength(7);
    for (const [code, status] of Object.entries(layout)) {
      expect(ERROR_CODES, code).toContain(code);
      expect(ERROR_HTTP_STATUS[code as ErrorCode], code).toBe(status);
    }
    // nothing the store says only to the command line, and nothing of the machine, is a code of its own
    for (const code of ['proposal_limit', 'schema_newer', 'state_unwritable', 'slots_full']) {
      expect(ERROR_CODES).not.toContain(code);
    }
  });

  it('reserves exactly alert_not_found: csrf_rejected is produced since the access chain (02 2.2)', () => {
    expect([...RESERVED_ERROR_CODES]).toEqual(['alert_not_found']);
    expect(ERROR_CODES).toContain('csrf_rejected');
  });

  it('TERMINAL_ERROR_CODES is the vocabulary of the terminal service, a subset of the catalogue (02 2.2)', () => {
    expect([...TERMINAL_ERROR_CODES].sort()).toEqual(
      [
        'terminal_unavailable',
        'claude_not_found',
        'folder_invalid',
        'terminal_limit',
        'terminal_not_found',
        'session_not_found',
        'resume_unavailable',
        'picker_busy',
      ].sort(),
    );
    for (const code of TERMINAL_ERROR_CODES) expect(ERROR_CODES).toContain(code);
  });

  it('the schema accepts catalogue codes only', () => {
    expect(ErrorCodeSchema.safeParse('cursor_invalid').success).toBe(true);
    expect(ErrorCodeSchema.safeParse('CURSOR_INVALID').success).toBe(false);
    expect(ErrorCodeSchema.safeParse('cursor_expired').success).toBe(false);
  });
});

describe('ErrorEnvelope (03 5.2)', () => {
  const ok = { error: { code: 'validation_failed', message: 'Invalid query.', requestId: 'r-0123456789ab' } };

  it('parses with and without details', () => {
    expect(ErrorEnvelopeSchema.safeParse(ok).success).toBe(true);
    const withDetails = {
      error: { ...ok.error, details: [{ path: 'limit', issue: 'too_big' }] },
    };
    expect(ErrorEnvelopeSchema.safeParse(withDetails).success).toBe(true);
  });

  it('is strict and checks the request id shape', () => {
    expect(ErrorEnvelopeSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, extra: 1 } }).success).toBe(false);
    expect(ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, requestId: 'x' } }).success).toBe(false);
    expect(ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, code: 'nope' } }).success).toBe(false);
    expect(
      ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, details: [{ path: 'q', issue: 'x', value: 'secret' }] } })
        .success,
    ).toBe(false);
  });
});
