// The `data` of the `term` commands (ADR 0116) and their exit codes. No shape of them can hold the bearer of a grant.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CLI_ERROR_CODES, cliExitCode } from '../errors.ts';
import { ERROR_CODES } from '../api/errors.ts';
import {
  TERM_API_ERROR_CLI_CODES,
  TERM_DATA_SCHEMAS,
  TERM_WAIT_EXIT_CODES,
  TermPauseDataSchema,
  TermStatusDataSchema,
  TermWaitDataSchema,
} from './term-results.ts';
import { CliEnvelopeSchema } from './envelope.ts';
import { WAIT_EXIT_CODES } from './watch.ts';

const BEARER = `cawg_${'B'.repeat(43)}`;
const brief = {
  readiness: 'blocked',
  reason: 'permission',
  lifecycle: 'waiting_input',
  rule: 'S-6',
  basis: 'observed',
  confidence: 'high',
};

/** Every property name of a JSON Schema, however deep. */
function propertyNames(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const item of node) propertyNames(item, out);
  else if (typeof node === 'object' && node !== null) {
    const entries: [string, unknown][] = Object.entries(node);
    for (const [key, value] of entries) {
      if (key === 'properties' && typeof value === 'object' && value !== null)
        for (const name of Object.keys(value)) out.add(name);
      propertyNames(value, out);
    }
  }
  return out;
}

describe('TC-CTL-09 no result of a term command can hold a bearer', () => {
  it('has one schema per command', () => {
    expect(Object.keys(TERM_DATA_SCHEMAS).sort()).toEqual(
      ['audit', 'interrupt', 'kill', 'ls', 'new', 'note', 'pause', 'prompt', 'result', 'status', 'wait'].sort(),
    );
  });

  it.each(Object.entries(TERM_DATA_SCHEMAS))('%s: strict, with no field of a bearer or a secret', (_name, schema) => {
    const json = z.toJSONSchema(schema, { io: 'output' });
    const names = [...propertyNames(json)];
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name).not.toMatch(/bearer|secret|authorization|cookie|password/i);
    // strict all the way down: no object of the document admits an unknown key
    const text = JSON.stringify(json);
    const objects = text.match(/"type":"object"/g)?.length ?? 0;
    expect(objects).toBeGreaterThan(0);
    expect(text.match(/"additionalProperties":false/g)?.length ?? 0).toBe(objects);
  });

  it('refuses a bearer that is put into an answer', () => {
    expect(TermPauseDataSchema.safeParse({ mode: 'paused' }).success).toBe(true);
    expect(TermPauseDataSchema.safeParse({ mode: 'paused', bearer: BEARER }).success).toBe(false);
    expect(TermStatusDataSchema.safeParse({ mode: 'off', grants: 0, whoami: null }).success).toBe(true);
    expect(TermStatusDataSchema.safeParse({ mode: 'off', grants: 0, whoami: null, bearer: BEARER }).success).toBe(
      false,
    );
    const wait = { name: 'app-2', outcome: 'blocked', state: brief, turn: null, evidence: [], elapsedMs: 5 };
    expect(TermWaitDataSchema.safeParse(wait).success).toBe(true);
    expect(TermWaitDataSchema.safeParse({ ...wait, bearer: BEARER }).success).toBe(false);
  });
});

describe('TC-CTL-08 the exit codes of the term commands', () => {
  it('shares 4 and 5 with `wait`, adds 20 and 23, and never uses 21 or 22', () => {
    expect(TERM_WAIT_EXIT_CODES).toEqual({ ready: 0, blocked: 20, timeout: 4, ended: 5, replaced: 23 });
    expect(TERM_WAIT_EXIT_CODES.timeout).toBe(WAIT_EXIT_CODES.timeout);
    expect(TERM_WAIT_EXIT_CODES.ended).toBe(WAIT_EXIT_CODES.ended);
  });

  it('maps each refusal of the control API to its CLI code and exit', () => {
    const exits: Record<string, number> = {};
    for (const [api, cli] of Object.entries(TERM_API_ERROR_CLI_CODES)) {
      expect(ERROR_CODES, api).toContain(api);
      expect(CLI_ERROR_CODES, api).toContain(cli);
      exits[api] = cliExitCode(cli);
    }
    expect(exits).toEqual({
      session_blocked: 20,
      session_replaced: 23,
      not_observable: 24,
      prompt_unverified: 24,
      session_busy: 25,
      human_active: 25,
      control_disabled: 26,
      grant_required: 26,
      taken_over: 26,
      control_budget: 27,
      grant_scope: 27,
      terminal_not_found: 27,
      prompt_invalid: 28,
      spawn_launch_unsafe: 28,
      folder_invalid: 28,
      validation_failed: 28,
      prompt_stalled: 29,
      interrupt_stalled: 29,
    });
  });

  it('lets a wait outcome be data with a non-zero exit and no error', () => {
    for (const exitCode of [4, 5, 20, 23]) {
      const envelope = {
        schema: 'mcs.cli/1',
        command: 'term wait',
        ok: false,
        exitCode,
        data: {},
        error: null,
        warnings: [],
      };
      expect(CliEnvelopeSchema.safeParse(envelope).success, String(exitCode)).toBe(true);
      expect(CliEnvelopeSchema.safeParse({ ...envelope, ok: true }).success, String(exitCode)).toBe(false);
    }
  });
});
