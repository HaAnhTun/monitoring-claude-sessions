// The wire contract of agent control (ADR 0116): strict schemas, closed vocabularies, the limits, the 17 routes and their
// access classes, the path rule of a grant route and the codes they list. The names, folders and ids here are invented.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  AUDIT_VERBS,
  CONTROL_LIMITS,
  ControlAuditLineSchema,
  ControlAuditQuerySchema,
  ControlAuditResponseSchema,
  ControlCreateGrantBodySchema,
  ControlCreateGrantResponseSchema,
  ControlEventSchema,
  ControlGrantParamsSchema,
  ControlInterruptResponseSchema,
  ControlKillResponseSchema,
  ControlModeSchema,
  ControlNoteBodySchema,
  ControlNoteResponseSchema,
  ControlNoteSchema,
  ControlPromptBodySchema,
  ControlPromptResponseSchema,
  ControlResultQuerySchema,
  ControlResultResponseSchema,
  ControlRevokeGrantResponseSchema,
  ControlSessionViewSchema,
  ControlSessionsResponseSchema,
  ControlSetModeBodySchema,
  ControlSpawnBodySchema,
  ControlSpawnResponseSchema,
  ControlStateBriefSchema,
  ControlTakeOverResponseSchema,
  ControlVerbSchema,
  ControlViewSchema,
  ControlWaitQuerySchema,
  ControlWaitResponseSchema,
  ControlWhoamiResponseSchema,
  ControlledSessionSchema,
  GrantBudgetsSchema,
  GrantKindSchema,
  GrantUsageSchema,
  GrantViewSchema,
  PromptTextSchema,
} from './control.ts';
import {
  ACCESS_POLICY,
  ROUTE_IDS,
  WRITE_ROUTE_IDS,
  buildPath,
  defineRoute,
  routeErrors,
  routes,
  type RouteId,
} from './routes.ts';

const AT = '2026-11-14T20:01:00.000Z';
const BEARER = `cawg_${'B'.repeat(43)}`;
const TOKEN = 'pt_3_0123456789ab';
const KEY = 'd--work-app';

const budgets = { maxChildren: 3, maxLive: 3, maxPrompts: 50, promptsPerMinute: 6 };
const used = { children: 1, live: 1, prompts: 2, uses: 9 };
const grant = {
  id: 'g_0123456789ab',
  label: 'nightly',
  kind: 'script',
  subject: null,
  verbs: ['observe', 'prompt'],
  folders: [{ key: KEY, path: 'D:\\work\\app' }],
  named: ['app-1'],
  allowUnpromptedChildren: false,
  budgets,
  used,
  createdAt: AT,
  expiresAt: AT,
  idleExpiresAt: null,
  lastUsedAt: null,
};
const brief = {
  readiness: 'ready',
  reason: null,
  lifecycle: 'turn_ended',
  rule: 'S-8b',
  basis: 'observed',
  confidence: 'high',
};
const view = {
  mode: 'on',
  pausedReason: null,
  grants: [grant],
  controlled: [{ name: 'app-2', grantId: grant.id, role: 'child', lastPromptAt: AT }],
  takenOver: ['app-3'],
  notes: [{ name: 'app-2', text: 'running tests', expiresAt: AT }],
  launchUnprompted: false,
  auditHealthy: true,
  accessCodes: { lastAt: AT, count: 2 },
  generatedAt: AT,
};
const session = {
  name: 'app-2',
  role: 'child',
  folder: 'app',
  startedAt: AT,
  state: brief,
  note: null,
  lastPrompt: { token: TOKEN, at: AT },
};
const auditLine = {
  v: 1,
  seq: 1,
  t: AT,
  grant: grant.id,
  label: 'nightly',
  subject: null,
  verb: 'prompt',
  session: 'app-2',
  outcome: 'ok',
  bytes: 12,
  fp: '0123456789ab',
  count: 1,
  prev: null,
};
const result = {
  trust: 'untrusted-transcript-text',
  turn: TOKEN,
  text: 'done',
  truncated: false,
  complete: true,
  toolCalls: 2,
  errors: 0,
  tokens: { delta: 120, lowerBound: false },
  matched: 'fingerprint',
  startedAt: AT,
  endedAt: AT,
};

/** Every strict object with a valid value: an extra key is refused on each. */
const SAMPLES: readonly [string, z.ZodType, Record<string, unknown>][] = [
  ['GrantBudgets', GrantBudgetsSchema, budgets],
  ['GrantUsage', GrantUsageSchema, used],
  ['GrantView', GrantViewSchema, grant],
  ['ControlledSession', ControlledSessionSchema, view.controlled[0] ?? {}],
  ['ControlNote', ControlNoteSchema, view.notes[0] ?? {}],
  ['ControlView', ControlViewSchema, view],
  ['ControlEvent', ControlEventSchema, { ...view, version: 1 }],
  ['ControlStateBrief', ControlStateBriefSchema, brief],
  ['ControlSessionView', ControlSessionViewSchema, session],
  ['ControlAuditLine', ControlAuditLineSchema, auditLine],
  ['ControlSetModeBody', ControlSetModeBodySchema, { mode: 'on' }],
  [
    'ControlCreateGrantBody',
    ControlCreateGrantBodySchema,
    {
      label: 'nightly',
      verbs: ['observe'],
      folders: [KEY],
      named: [],
      ttlSeconds: 14400,
      budgets,
      allowUnpromptedChildren: false,
    },
  ],
  ['ControlCreateGrantResponse', ControlCreateGrantResponseSchema, { grant, bearer: BEARER }],
  ['ControlRevokeGrantResponse', ControlRevokeGrantResponseSchema, { id: grant.id }],
  ['ControlGrantParams', ControlGrantParamsSchema, { id: grant.id }],
  ['ControlTakeOverResponse', ControlTakeOverResponseSchema, { name: 'app-2', grants: 1 }],
  ['ControlAuditResponse', ControlAuditResponseSchema, { lines: [auditLine], total: 1 }],
  [
    'ControlWhoamiResponse',
    ControlWhoamiResponseSchema,
    {
      mode: 'on',
      grant: {
        id: grant.id,
        label: grant.label,
        kind: 'script',
        subject: null,
        verbs: grant.verbs,
        budgets,
        used,
        expiresAt: AT,
        idleExpiresAt: null,
      },
      launchUnprompted: false,
      promptsEnabled: true,
    },
  ],
  ['ControlSessionsResponse', ControlSessionsResponseSchema, { sessions: [session] }],
  ['ControlSpawnBody', ControlSpawnBodySchema, { folder: 'D:\\work\\app', prompt: 'run the tests' }],
  [
    'ControlSpawnResponse',
    ControlSpawnResponseSchema,
    { name: 'app-2', folder: 'app', state: brief, startedReady: true, prompt: { token: TOKEN, submittedAt: AT } },
  ],
  ['ControlPromptBody', ControlPromptBodySchema, { text: 'run the tests', key: 'k1' }],
  [
    'ControlPromptResponse',
    ControlPromptResponseSchema,
    { token: TOKEN, submittedAt: AT, state: brief, duplicate: false },
  ],
  [
    'ControlWaitResponse',
    ControlWaitResponseSchema,
    { outcome: 'ready', state: brief, turn: TOKEN, evidence: ['turn ended'], elapsedMs: 10 },
  ],
  ['ControlResultResponse', ControlResultResponseSchema, result],
  ['ControlInterruptResponse', ControlInterruptResponseSchema, { name: 'app-2', sent: false, reason: 'idle' }],
  ['ControlKillResponse', ControlKillResponseSchema, { name: 'app-2' }],
  ['ControlNoteBody', ControlNoteBodySchema, { text: 'running tests', ttlSeconds: 60 }],
  ['ControlNoteResponse', ControlNoteResponseSchema, { name: 'app-2', expiresAt: AT }],
];

describe('TC-CTL-01 the schemas of agent control are strict', () => {
  it.each(SAMPLES)('%s takes its sample and refuses an extra key', (_name, schema, sample) => {
    const parsed = schema.safeParse(sample);
    expect(parsed.error?.issues ?? []).toEqual([]);
    expect(schema.safeParse({ ...sample, extra: 1 }).success).toBe(false);
  });

  it('closes every vocabulary', () => {
    expect(ControlVerbSchema.safeParse('approve').success).toBe(false);
    expect(ControlModeSchema.safeParse('auto').success).toBe(false);
    expect(GrantKindSchema.safeParse('script').success).toBe(true);
    expect(GrantKindSchema.safeParse('session').success).toBe(false);
    expect(ControlStateBriefSchema.safeParse({ ...brief, readiness: 'completed' }).success).toBe(false);
    expect(ControlStateBriefSchema.safeParse({ ...brief, reason: 'because' }).success).toBe(false);
    expect(ControlResultResponseSchema.safeParse({ ...result, trust: 'trusted' }).success).toBe(false);
  });

  it('has no operation on the wire that types keys, answers a dialog or names a command (I4)', () => {
    const forbidden = ['keys', 'bytes', 'raw', 'command', 'args', 'argv', 'env', 'cwd', 'signal', 'approve', 'hook'];
    for (const id of ROUTE_IDS.filter((candidate) => routes[candidate].access === 'grant')) {
      const body = routes[id].body;
      if (!(body instanceof z.ZodObject)) continue;
      for (const key of forbidden) expect(Object.keys(body.shape), id).not.toContain(key);
    }
  });

  it('bounds a prompt by characters and by UTF-8 bytes, and leaves the content rules to the engine', () => {
    expect(PromptTextSchema.safeParse('x').success).toBe(true);
    expect(PromptTextSchema.safeParse('').success).toBe(false);
    expect(PromptTextSchema.safeParse('x'.repeat(16384)).success).toBe(true);
    expect(PromptTextSchema.safeParse('x'.repeat(16385)).success).toBe(false);
    // two bytes each: 8192 fit, 8193 do not, although both are far below 16384 characters
    expect(PromptTextSchema.safeParse('é'.repeat(8192)).success).toBe(true);
    expect(PromptTextSchema.safeParse('é'.repeat(8193)).success).toBe(false);
    // a leading mode character or an escape byte is `prompt_invalid` of the encoder, never `validation_failed`
    expect(PromptTextSchema.safeParse('!dir').success).toBe(true);
  });

  it('bounds a note in code points and a session folder to one segment, never a path', () => {
    const astral = '\u{1F600}';
    expect(ControlNoteBodySchema.safeParse({ text: astral.repeat(80) }).success).toBe(true);
    expect(ControlNoteBodySchema.safeParse({ text: astral.repeat(81) }).success).toBe(false);
    expect(ControlNoteSchema.safeParse({ name: 'a', text: astral.repeat(80), expiresAt: AT }).success).toBe(true);
    expect(ControlNoteSchema.safeParse({ name: 'a', text: 'x'.repeat(81), expiresAt: AT }).success).toBe(false);
    for (const folder of ['D:\\work\\app', 'work/app', 'x'.repeat(65)])
      expect(ControlSessionViewSchema.safeParse({ ...session, folder }).success, folder).toBe(false);
  });

  it('keeps the grant body inside the hard caps', () => {
    const body = SAMPLES.find(([name]) => name === 'ControlCreateGrantBody')?.[2] ?? {};
    const refused = (change: Record<string, unknown>): boolean =>
      !ControlCreateGrantBodySchema.safeParse({ ...body, ...change }).success;
    expect(refused({ ttlSeconds: 899 })).toBe(true);
    expect(refused({ ttlSeconds: 86401 })).toBe(true);
    expect(refused({ budgets: { ...budgets, maxChildren: 7 } })).toBe(true);
    expect(refused({ budgets: { ...budgets, maxLive: 7 } })).toBe(true);
    expect(refused({ budgets: { ...budgets, maxPrompts: 201 } })).toBe(true);
    expect(refused({ budgets: { ...budgets, promptsPerMinute: 13 } })).toBe(true);
    expect(refused({ budgets: { ...budgets, promptsPerMinute: 0 } })).toBe(true);
    expect(refused({ verbs: [] })).toBe(true);
    expect(refused({ verbs: ['observe', 'observe'] })).toBe(true);
    expect(refused({ label: 'a\nb' })).toBe(true);
    expect(refused({ folders: ['D:\\work\\app'] })).toBe(true);
  });

  it('reads the wait, result and audit queries from their text form, with defaults', () => {
    expect(ControlWaitQuerySchema.parse({})).toEqual({ timeoutMs: 120000 });
    expect(ControlWaitQuerySchema.parse({ after: TOKEN, until: 'ready,ended', timeoutMs: '1000' })).toEqual({
      after: TOKEN,
      until: ['ready', 'ended'],
      timeoutMs: 1000,
    });
    for (const bad of [{ until: 'completed' }, { timeoutMs: '999' }, { timeoutMs: '240001' }, { after: 'last' }])
      expect(ControlWaitQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(ControlResultQuerySchema.parse({})).toEqual({ turn: 'last' });
    expect(ControlResultQuerySchema.parse({ turn: TOKEN })).toEqual({ turn: TOKEN });
    expect(ControlResultQuerySchema.safeParse({ turn: 'first' }).success).toBe(false);
    expect(ControlAuditQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(ControlAuditQuerySchema.parse({ limit: '200' })).toEqual({ limit: 200 });
    expect(ControlAuditQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
  });

  it('records metadata only in an audit line: no key that could hold text, a path or a secret', () => {
    expect(Object.keys(ControlAuditLineSchema.shape).sort()).toEqual(
      [
        'v',
        'seq',
        't',
        'grant',
        'label',
        'subject',
        'verb',
        'session',
        'outcome',
        'bytes',
        'fp',
        'count',
        'prev',
      ].sort(),
    );
    expect(ControlAuditLineSchema.safeParse({ ...auditLine, outcome: 'D:\\work' }).success).toBe(false);
    expect(ControlAuditLineSchema.safeParse({ ...auditLine, outcome: 'spawn_launch_unsafe' }).success).toBe(true);
    expect([...AUDIT_VERBS]).toEqual([
      'auth',
      'whoami',
      'ls',
      'spawn',
      'prompt',
      'wait',
      'result',
      'interrupt',
      'kill',
      'note',
      'mode',
      'pause',
      'resume',
      'grant_create',
      'grant_revoke',
      'grant_expire',
      'take_over',
      'access_code',
    ]);
  });

  it('converts every schema to JSON Schema, both ways', () => {
    for (const [name, schema] of SAMPLES) {
      expect(() => z.toJSONSchema(schema, { io: 'input' }), name).not.toThrow();
      expect(() => z.toJSONSchema(schema, { io: 'output' }), name).not.toThrow();
    }
  });
});

describe('TC-CTL-03 CONTROL_LIMITS', () => {
  it('pins the hard caps of a grant and of a request', () => {
    expect(CONTROL_LIMITS).toEqual({
      scriptTtlSeconds: { min: 900, default: 14400, max: 86400 },
      maxGrants: 8,
      grantFoldersMax: 16,
      grantNamedMax: 16,
      maxChildren: { default: 3, cap: 6 },
      maxLive: { default: 3, cap: 6 },
      maxPrompts: { default: 50, cap: 200 },
      promptsPerMinute: { default: 6, cap: 12 },
      promptMaxBytes: 16384,
      promptBodyMaxBytes: 65536,
      requestsPerSecond: 20,
      requestsBurst: 40,
      noteMaxChars: 80,
      noteTtlSeconds: { default: 1800, max: 14400 },
      waitMinMs: 1000,
      waitDefaultMs: 120000,
      waitMaxMs: 240000,
      waitsPerGrant: 4,
      waitsPerInstance: 16,
      resultMaxBytes: 65536,
      auditTailMax: 200,
    });
  });

  it('has no limit of a consent flow or of a session grant', () => {
    for (const key of Object.keys(CONTROL_LIMITS)) expect(key).not.toMatch(/consent|session|credential|idle/i);
  });
});

const HUMAN: readonly [RouteId, 'GET' | 'POST', string, readonly string[]][] = [
  ['controlState', 'GET', '/api/v3/terminal/control/state', []],
  ['controlSetMode', 'POST', '/api/v3/terminal/control/mode', ['terminal_unavailable']],
  [
    'controlCreateGrant',
    'POST',
    '/api/v3/terminal/control/grants',
    ['control_disabled', 'grant_not_found', 'control_budget'],
  ],
  ['controlRevokeGrant', 'POST', '/api/v3/terminal/control/grants/:id/revoke', ['grant_not_found']],
  ['controlPause', 'POST', '/api/v3/terminal/control/pause', []],
  ['controlResume', 'POST', '/api/v3/terminal/control/resume', ['control_disabled']],
  ['controlTakeOver', 'POST', '/api/v3/terminal/control/sessions/:name/take-over', ['terminal_not_found']],
  ['controlAudit', 'GET', '/api/v3/terminal/control/audit', []],
];

const TARGET = ['terminal_not_found', 'grant_scope', 'taken_over'] as const;
const AGENT: readonly [RouteId, 'GET' | 'POST', string, readonly string[]][] = [
  ['controlWhoami', 'GET', '/api/v3/control/grant', []],
  ['controlSessions', 'GET', '/api/v3/control/sessions', ['grant_scope']],
  [
    'controlSpawn',
    'POST',
    '/api/v3/control/sessions',
    [
      'folder_invalid',
      'control_budget',
      'spawn_launch_unsafe',
      'prompt_invalid',
      'prompt_unverified',
      'prompt_stalled',
      'session_busy',
      'human_active',
      'terminal_limit',
      'terminal_unavailable',
      'claude_not_found',
      'grant_scope',
    ],
  ],
  [
    'controlPrompt',
    'POST',
    '/api/v3/control/sessions/:name/prompt',
    [
      ...TARGET,
      'prompt_invalid',
      'prompt_unverified',
      'session_busy',
      'session_blocked',
      'not_observable',
      'human_active',
      'control_budget',
      'prompt_stalled',
    ],
  ],
  ['controlWait', 'GET', '/api/v3/control/sessions/:name/wait', [...TARGET, 'control_budget', 'control_disabled']],
  ['controlResult', 'GET', '/api/v3/control/sessions/:name/result', [...TARGET, 'not_observable', 'session_replaced']],
  [
    'controlInterrupt',
    'POST',
    '/api/v3/control/sessions/:name/interrupt',
    [...TARGET, 'session_blocked', 'not_observable', 'human_active', 'session_busy', 'interrupt_stalled'],
  ],
  ['controlKill', 'POST', '/api/v3/control/sessions/:name/kill', [...TARGET]],
  ['controlNote', 'POST', '/api/v3/control/sessions/:name/note', [...TARGET, 'control_budget']],
];

describe('TC-CTL-04 the 17 routes and their two groups', () => {
  it.each([...HUMAN, ...AGENT])('%s: method, path and specific errors', (id, method, path, errors) => {
    const route = routes[id];
    expect(route.id).toBe(id);
    expect(route.method).toBe(method);
    expect(route.path).toBe(path);
    expect([...route.errors].sort()).toEqual([...errors].sort());
    expect(route.summary.length).toBeGreaterThan(20);
    expect(route.summary.endsWith('.')).toBe(true);
    expect(route.successStatus).toBe(200);
    expect(route.contentType).toBe('application/json');
  });

  it('has 8 routes for a person behind the cookie and 9 for an agent behind a grant, and nothing else', () => {
    expect(HUMAN).toHaveLength(8);
    expect(AGENT).toHaveLength(9);
    for (const [id] of HUMAN) {
      expect(routes[id].access, id).toBe('session');
      expect(ACCESS_POLICY[id], id).toBe('session');
    }
    expect(ROUTE_IDS.filter((id) => routes[id].access === 'grant').sort()).toEqual(AGENT.map(([id]) => id).sort());
    expect(ROUTE_IDS.filter((id) => ACCESS_POLICY[id] === 'grant').sort()).toEqual(AGENT.map(([id]) => id).sort());
    expect(ROUTE_IDS.filter((id) => id.startsWith('control')).sort()).toEqual(
      [...HUMAN, ...AGENT].map(([id]) => id).sort(),
    );
    // there is no consent route
    for (const id of ROUTE_IDS) expect(routes[id].path, id).not.toContain('consent');
  });

  it('lists the 11 writes of the group; a prompt and a spawn may be 64 KiB, every other body 4 KiB', () => {
    const writes = [...HUMAN, ...AGENT].filter(([, method]) => method === 'POST').map(([id]) => id);
    expect(writes).toHaveLength(11);
    expect(WRITE_ROUTE_IDS).toEqual(expect.arrayContaining(writes));
    for (const id of writes) {
      const large = id === 'controlSpawn' || id === 'controlPrompt';
      expect(routes[id].maxBodyBytes, id).toBe(large ? 65536 : 4096);
    }
  });

  it('builds paths from a grant id and a session name only', () => {
    expect(buildPath(routes.controlRevokeGrant, { id: 'g_0123456789ab' })).toBe(
      '/api/v3/terminal/control/grants/g_0123456789ab/revoke',
    );
    expect(buildPath(routes.controlPrompt, { name: 'app-2' })).toBe('/api/v3/control/sessions/app-2/prompt');
    expect(() => buildPath(routes.controlRevokeGrant, { id: 'x' })).toThrow(TypeError);
    expect(() => buildPath(routes.controlKill, { name: '../a' })).toThrow(TypeError);
  });

  it('a grant route derives the codes of the grant guard, and no access_required', () => {
    for (const [id] of AGENT) {
      const errors = routeErrors(routes[id]);
      expect(errors, id).toEqual(
        expect.arrayContaining(['grant_required', 'control_disabled', 'control_budget', 'access_rate_limited']),
      );
      expect(errors, id).not.toContain('access_required');
      expect(new Set(errors).size, id).toBe(errors.length);
    }
    for (const [id] of HUMAN) {
      expect(routeErrors(routes[id]), id).toContain('access_required');
      expect(routeErrors(routes[id]), id).not.toContain('grant_required');
    }
  });
});

describe('TC-CTL-05 the path decides the credential class', () => {
  const spec = {
    id: 'x',
    method: 'GET',
    params: null,
    query: null,
    body: null,
    response: z.strictObject({}),
    successStatus: 200,
    errors: [],
    summary: 'Test route.',
    contentType: 'application/json',
  } as const;

  it('refuses a grant route outside /api/v3/control/', () => {
    for (const path of ['/api/v3/x', '/api/v3/terminal/control/x', '/api/v3/controlx'])
      expect(() => defineRoute({ ...spec, path, access: 'grant' }), path).toThrow(/grant/);
    expect(() => defineRoute({ ...spec, path: '/api/v3/control/x', access: 'grant' })).not.toThrow();
  });

  it('refuses every other access class below /api/v3/control/', () => {
    for (const access of ['open', 'reader', 'session'] as const)
      expect(() => defineRoute({ ...spec, path: '/api/v3/control/x', access }), access).toThrow(/grant/);
    expect(() => defineRoute({ ...spec, path: '/api/v3/control/x' })).toThrow(/grant/);
  });

  it('holds for the whole registry', () => {
    for (const id of ROUTE_IDS)
      expect(routes[id].path.startsWith('/api/v3/control/'), id).toBe(routes[id].access === 'grant');
  });
});
