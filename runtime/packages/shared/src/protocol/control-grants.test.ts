// The zod-free constants of agent control (ADR 0116): the closed lists and the shapes of ids and secrets.
import { describe, expect, it } from 'vitest';

import {
  CONTROL_BEARER_RE,
  CONTROL_MODES,
  CONTROL_PAUSED_REASONS,
  CONTROL_ROUTE_PREFIX,
  CONTROL_VERBS,
  GRANT_ID_RE,
  GRANT_KINDS,
  GRANT_LABEL_RE,
  IDEMPOTENCY_KEY_RE,
  PROMPT_TOKEN_RE,
} from './control-grants.ts';
import * as protocol from './index.ts';

describe('TC-CTL-02 the closed lists and the shapes of agent control', () => {
  it('names the verbs, the modes and the one grant kind of this release', () => {
    expect([...CONTROL_VERBS]).toEqual(['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note']);
    expect([...CONTROL_MODES]).toEqual(['off', 'on', 'paused']);
    expect([...CONTROL_PAUSED_REASONS]).toEqual(['human', 'audit_failed']);
    // script grants only: there is no session grant and no consent flow (ADR 0116)
    expect([...GRANT_KINDS]).toEqual(['script']);
    expect(CONTROL_ROUTE_PREFIX).toBe('/api/v3/control/');
  });

  it('pins the shape of a grant id and of the bearer of a grant', () => {
    expect(GRANT_ID_RE.test('g_0123456789ab')).toBe(true);
    for (const bad of ['g_0123456789a', 'g_0123456789abc', 'g_0123456789AB', 'c_0123456789ab', ''])
      expect(GRANT_ID_RE.test(bad), bad).toBe(false);
    expect(CONTROL_BEARER_RE.test(`cawg_${'A'.repeat(43)}`)).toBe(true);
    expect(CONTROL_BEARER_RE.test(`cawg_${'a-_9'.repeat(10)}abc`)).toBe(true);
    for (const bad of [`cawg_${'A'.repeat(42)}`, `cawg_${'A'.repeat(44)}`, 'A'.repeat(48), `cawg_${'='.repeat(43)}`])
      expect(CONTROL_BEARER_RE.test(bad), bad).toBe(false);
  });

  it('pins the shapes of a prompt token, an idempotency key and a grant label', () => {
    expect(PROMPT_TOKEN_RE.test('pt_1_0123456789ab')).toBe(true);
    expect(PROMPT_TOKEN_RE.test('pt_999999_0123456789ab')).toBe(true);
    for (const bad of ['pt__0123456789ab', 'pt_1000000_0123456789ab', 'pt_1_0123456789a', 'last'])
      expect(PROMPT_TOKEN_RE.test(bad), bad).toBe(false);
    expect(IDEMPOTENCY_KEY_RE.test('a-_9')).toBe(true);
    expect(IDEMPOTENCY_KEY_RE.test('k'.repeat(64))).toBe(true);
    for (const bad of ['', 'k'.repeat(65), 'a b', 'a.b']) expect(IDEMPOTENCY_KEY_RE.test(bad), bad).toBe(false);
    expect(GRANT_LABEL_RE.test('nightly build.1_a-b')).toBe(true);
    expect(GRANT_LABEL_RE.test('L'.repeat(40))).toBe(true);
    for (const bad of ['', ' lead', 'L'.repeat(41), 'a\nb', 'a/b', '<b>'])
      expect(GRANT_LABEL_RE.test(bad), bad).toBe(false);
    // the label is too short to hold a bearer
    expect(GRANT_LABEL_RE.test(`cawg_${'A'.repeat(43)}`)).toBe(false);
  });

  it('is exported by the protocol entry, which the control channel imports without zod', () => {
    expect(protocol.CONTROL_VERBS).toBe(CONTROL_VERBS);
    expect(protocol.CONTROL_MODES).toBe(CONTROL_MODES);
    expect(protocol.CONTROL_BEARER_RE).toBe(CONTROL_BEARER_RE);
  });
});
