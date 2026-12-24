// No transcript content reaches the database, the spool, a metadata answer, a log or an error (03 19.2 and 19.8): DA-T-PRIV-1,
// DA-T-PRIV-2, DA-T-E-1 and DA-T-PRIV-4 end to end on a real instance with the real hook handler. A Claude home is seeded with a
// sentinel in every place a body can live (prompt, reply, thinking, tool input and result, attachment, bookkeeping records,
// lines that are not JSON, hook payload fields), ingested, and then searched for. The two bounded copies the design allows are
// used as the positive controls: the first 70 code points of an unmatched session's first prompt (its label) and the first line
// of a tool input (its summary).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { openSqlite } from '@mcs/engine';
import { routes } from '@mcs/shared';
import { CANARY, TranscriptBuilder, httpRequest, readSse, scanFilesFor, waitFor } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  MAY_REFUSE,
  found,
  getJson,
  pathsOfKind,
  routePlan,
  settled,
  writeSubagent,
  type RouteIds,
} from '../isolation/_data.ts';
import {
  enableHooks,
  forward,
  hookSource,
  spoolEnvelopes,
  transcriptsFolder,
  watchTranscriptsIn,
} from '../isolation/_hooks.ts';
import { START_TIMEOUT_MS, closeAll, initTask, startTask, type TaskHome } from './_server.ts';

const SLUG = 'demo';
const UNMATCHED = 'ab0ab0ab-0000-4000-8000-0000000000a1';
const MATCHED = 'cd0cd0cd-0000-4000-8000-0000000000c1';
const AGENT = 'abcdabcdabcdabcda';

/** Bodies: none of these may be stored or served as metadata. */
const BODY = {
  promptPastTheLabel: CANARY.prompt,
  laterPrompt: 'SNTL-later-prompt-4c1a',
  matchedPrompt: 'SNTL-matched-prompt-77b2',
  reply: 'SNTL-reply-9e30',
  thinking: CANARY.thinking,
  signature: 'SNTL-signature-12fa',
  toolResult: CANARY.toolResult,
  toolUseResult: 'SNTL-tooluseresult-55d1',
  toolError: 'SNTL-toolerror-0ab8',
  inputSecondLine: 'SNTL-input-second-line-6f4e',
  writeContent: 'SNTL-write-content-3d9c',
  editText: 'SNTL-edit-text-b70a',
  agentPrompt: 'SNTL-agent-prompt-c2e5',
  agentReply: 'SNTL-agent-reply-8d16',
  attachment: CANARY.attachment,
  queuedCommand: 'SNTL-queued-command-ef21',
  compaction: 'SNTL-compaction-a913',
  lastPrompt: 'SNTL-last-prompt-5b0d',
  queueOperation: 'SNTL-queue-operation-471e',
  notification: 'SNTL-notification-93c7',
  apiError: 'SNTL-api-error-6a02',
  // a JSON parse error quotes the first characters of its input: short enough to be inside the quote
  badLine: 'ZQXBAD7',
} as const;

/** Fields of hook payloads that the handler drops or reduces to a length. */
const HOOK_BODY = {
  prompt: 'SNTL-hook-prompt-0c4d',
  input: 'SNTL-hook-input-d5a1',
  response: 'SNTL-hook-response-7e88',
  error: 'SNTL-hook-error-21bf',
  lastMessage: 'SNTL-hook-last-message-f063',
  compactSummary: 'SNTL-hook-compact-2a9b',
  taskDescription: 'SNTL-hook-task-84ce',
} as const;

const NEEDLES: readonly string[] = [...Object.values(BODY), ...Object.values(HOOK_BODY)];

const KEPT_PREFIX = 'FIXTURE-KEPT-PREFIX';
const SUMMARY_MARK = 'FIXTURE-SUMMARY-LINE';
const FIRST_PROMPT = `${KEPT_PREFIX} ${'padding '.repeat(10)}${BODY.promptPastTheLabel}`;

function record(type: string, sessionId: string, extra: Record<string, unknown>): Record<string, unknown> {
  return { type, sessionId, timestamp: new Date(Date.now() - 60_000).toISOString(), ...extra };
}

function seedUnmatched(b: TranscriptBuilder): void {
  b.user(FIRST_PROMPT);
  b.raw(
    record('assistant', UNMATCHED, {
      uuid: 'ab0ab0ab-0000-4000-8000-000000000001',
      message: {
        id: 'msg_privacy_thinking',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'thinking', thinking: BODY.thinking, signature: BODY.signature }],
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    }),
  );
  const bash = b.toolUse('Bash', { command: `echo ${SUMMARY_MARK}\n# ${BODY.inputSecondLine}` });
  b.toolResult(bash, {
    content: BODY.toolResult,
    toolUseResult: { stdout: BODY.toolUseResult, stderr: BODY.toolUseResult, interrupted: false },
  });
  const write = b.toolUse('Write', { file_path: 'FIXTURE/out.txt', content: BODY.writeContent });
  b.toolResult(write, { isError: true, content: BODY.toolError });
  const edit = b.toolUse('Edit', { file_path: 'FIXTURE/a.txt', old_string: BODY.editText, new_string: BODY.editText });
  b.toolResult(edit, { content: BODY.toolResult });
  const agent = b.toolUse('Agent', { description: 'FIXTURE agent task', prompt: BODY.agentPrompt });
  b.toolResult(agent, {
    content: BODY.agentReply,
    toolUseResult: { agentId: AGENT, status: 'completed', prompt: BODY.agentPrompt, content: BODY.agentReply },
  });
  b.attachment('hook_success', { content: BODY.attachment, stdout: BODY.attachment, stderr: BODY.attachment });
  b.attachment('queued_command', { prompt: BODY.queuedCommand });
  b.attachment('task_status', { deltaSummary: BODY.attachment });
  b.attachment('structured_output', { data: { note: BODY.attachment } });
  b.attachment('environment', { content: BODY.attachment });
  b.raw(record('queue-operation', UNMATCHED, { operation: 'enqueue', content: BODY.queueOperation }));
  b.raw(record('last-prompt', UNMATCHED, { lastPrompt: BODY.lastPrompt }));
  b.raw(
    record('user', UNMATCHED, {
      uuid: 'ab0ab0ab-0000-4000-8000-000000000002',
      isCompactSummary: true,
      message: { role: 'user', content: BODY.compaction },
    }),
  );
  b.raw(
    record('user', UNMATCHED, {
      uuid: 'ab0ab0ab-0000-4000-8000-000000000003',
      origin: { kind: 'task-notification', producer: 'session-task' },
      message: {
        role: 'user',
        content: `<task-notification>\n<task-id>task_fixture_1</task-id>\n<status>completed</status>\n<summary>${BODY.notification}</summary>\n<result>${BODY.notification}</result>\n</task-notification>`,
      },
    }),
  );
  b.raw(
    record('assistant', UNMATCHED, {
      uuid: 'ab0ab0ab-0000-4000-8000-000000000004',
      isApiErrorMessage: true,
      apiErrorStatus: 529,
      error: 'server_error',
      message: {
        id: 'msg_privacy_error',
        type: 'message',
        role: 'assistant',
        model: '<synthetic>',
        content: [{ type: 'text', text: BODY.apiError }],
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    }),
  );
  b.user(BODY.laterPrompt);
  b.assistant({ messageId: 'msg_privacy_reply', text: BODY.reply });
  b.invalidLine(`${BODY.badLine} is not a record`);
  b.invalidLine(`{"type":"user","message":{"content":"${BODY.badLine}`);
}

interface Seeded {
  readonly task: TaskHome;
  readonly dir: string;
  readonly ids: RouteIds;
}

let seeded: Seeded;

const dbPathOf = (task: TaskHome): string => join(task.ws, 'data', 'monitor.db');

async function configure(task: TaskHome, set: string): Promise<void> {
  const run = await task.mcs(['configure', '--task', SLUG, '--set', set, '--reason', 'privacy suite']);
  expect(run.code, run.stderr).toBe(0);
}

/** Every value of every row of every table, as text: the logical dump of the database. */
function dumpOf(task: TaskHome): string {
  const db = openSqlite(dbPathOf(task), { readonly: true, fileMustExist: true, timeoutMs: 5000 });
  try {
    const tables = db.prepare<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    return tables.map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())).join('\n');
  } finally {
    db.close();
  }
}

/** The hook events the handler sends, each with a body in a field the handler must drop or count. */
async function fireHooks(task: TaskHome, dir: string): Promise<number> {
  const source = hookSource(task.env, dir, UNMATCHED);
  const input = { command: `echo FIXTURE\n${HOOK_BODY.input}`, content: HOOK_BODY.input };
  const tool = { tool_name: 'Bash', tool_input: input, tool_use_id: 'toolu_privacy_hook_1' };
  const events = [
    ['UserPromptSubmit', { prompt: HOOK_BODY.prompt, session_title: HOOK_BODY.prompt }],
    ['PreToolUse', tool],
    ['PermissionRequest', tool],
    ['PermissionDenied', tool],
    ['PostToolUse', { ...tool, tool_response: { stdout: HOOK_BODY.response, stderr: HOOK_BODY.response } }],
    ['PostToolUseFailure', { ...tool, error: `Exit code 1\n${HOOK_BODY.error}` }],
    ['PostToolBatch', { tool_calls: [{ ...tool, tool_response: HOOK_BODY.response }] }],
    ['SubagentStop', { last_assistant_message: HOOK_BODY.lastMessage }],
    ['Stop', { last_assistant_message: HOOK_BODY.lastMessage }],
    ['StopFailure', { last_assistant_message: HOOK_BODY.lastMessage }],
    ['PreCompact', { custom_instructions: HOOK_BODY.compactSummary }],
    ['PostCompact', { compact_summary: HOOK_BODY.compactSummary }],
    ['TaskCreated', { task_description: HOOK_BODY.taskDescription }],
  ] as const;
  for (const [event, extra] of events) await source.fire(event, extra);
  return events.length;
}

beforeAll(async () => {
  const task = await initTask('data-privacy');
  // the most talkative log: whatever it writes about a request is what the scans must find clean
  task.env['MCS_LOG_LEVEL'] = 'debug';
  const dir = transcriptsFolder(task.env, 'privacy');
  const workspace = { slug: SLUG, dir: task.ws, mcs: (args: readonly string[]) => task.mcs(args) };
  await watchTranscriptsIn(workspace, dir);
  await configure(task, `session_rules=${JSON.stringify([{ match: 'TASK=([0-9]+)', label: 'task {1}' }])}`);
  await configure(task, 'include_unmatched=true');
  enableHooks(workspace);

  const builder = (sessionId: string): TranscriptBuilder =>
    new TranscriptBuilder({ sessionId, cwd: forward(join(dir, 'FIXTURE-cwd')), startMs: Date.now() - 600_000 });
  const unmatched = builder(UNMATCHED);
  seedUnmatched(unmatched);
  unmatched.write(join(dir, `${UNMATCHED}.jsonl`));
  writeSubagent(dir, UNMATCHED, AGENT, (b) => {
    b.user(BODY.agentPrompt);
    b.assistant({ messageId: 'msg_privacy_agent', text: BODY.agentReply });
  });
  const matched = builder(MATCHED);
  matched.user(`TASK=42 ${BODY.matchedPrompt}`);
  matched.assistant({ messageId: 'msg_privacy_matched', text: BODY.reply });
  matched.write(join(dir, `${MATCHED}.jsonl`));

  await startTask(task);
  await settled(task.port, [UNMATCHED, MATCHED]);
  const sent = await fireHooks(task, dir);
  await waitFor(() => spoolEnvelopes({ dir: task.ws }).length === sent, { what: 'every hook line in the spool' });
  await waitFor(
    () => {
      const dump = openSqlite(dbPathOf(task), { readonly: true, fileMustExist: true, timeoutMs: 5000 });
      try {
        const row = dump
          .prepare<{ n: number }>('SELECT count(DISTINCT hook_event) AS n FROM events WHERE hook_event IS NOT NULL')
          .get();
        return (row?.n ?? 0) >= 8;
      } finally {
        dump.close();
      }
    },
    { what: 'the hook events in the database', timeoutMs: 60_000, intervalMs: 250 },
  );
  await settled(task.port, [UNMATCHED, MATCHED]);

  const events = routes.listEvents.response.parse((await getJson(task.port, '/api/v3/events?limit=1')).body);
  const board = routes.workItemBoard.response.parse((await getJson(task.port, '/api/v3/work-items')).body);
  const eventId = events.items[0]?.id;
  if (eventId === undefined) throw new Error('the instance has no event');
  seeded = {
    task,
    dir,
    ids: { sessionId: UNMATCHED, agentId: AGENT, eventId, workItemId: board.items[0]?.id ?? 1 },
  };
}, 2 * START_TIMEOUT_MS);

afterAll(closeAll, START_TIMEOUT_MS);

/** Every metadata route for the unmatched and for the matched session. */
function metadataPaths(ids: RouteIds): { route: string; path: string }[] {
  const both = [ids.sessionId, MATCHED].flatMap((sessionId) =>
    pathsOfKind(routePlan({ ...ids, sessionId }), 'metadata'),
  );
  return [...new Map(both.map((entry) => [entry.path, entry])).values()];
}

describe('data privacy (DA-T-PRIV-1, DA-T-PRIV-2, DA-T-E-1, DA-T-PRIV-4)', () => {
  it('DA-T-PRIV-1 the database, its WAL, the spool and every other file of the monitor hold no body', () => {
    const { task } = seeded;
    // the sentinels of the transcripts are really on disk, where the monitor read them
    const inHome = new Set(scanFilesFor([task.claudeHome], Object.values(BODY)).map((hit) => hit.needle));
    expect([...inHome].sort()).toEqual(Object.values(BODY).sort());

    // the workspace holds the database and its WAL, the spool, the logs and the audit; the per-user folder holds the routes
    expect(scanFilesFor([task.ws, task.mcsHome], NEEDLES)).toEqual([]);

    const dump = dumpOf(task);
    expect(found(dump, NEEDLES)).toEqual([]);
    // the two bounded copies the design allows are there, so the dump is the real one
    expect(dump).toContain(Array.from(FIRST_PROMPT).slice(0, 70).join(''));
    expect(dump).toContain(`echo ${SUMMARY_MARK}`);
    expect(dump).toContain('task 42');
  });

  it('DA-T-PRIV-2 no metadata route, stream frame or command without --include-text says a body', async () => {
    const { task, ids } = seeded;
    const bodies: string[] = [];
    for (const { route, path } of metadataPaths(ids)) {
      const reply = await getJson(task.port, path);
      if (!MAY_REFUSE.has(route)) expect(reply.status, `${route} ${path}`).toBe(200);
      expect(found(reply.text, NEEDLES), `${route} ${path}`).toEqual([]);
      bodies.push(reply.text);
    }
    const all = bodies.join('\n');
    expect(all).toContain(KEPT_PREFIX);
    expect(all).toContain(SUMMARY_MARK);
    // the text routes of the same session do say the bodies: the sentinels are within reach of the server
    const transcript = await getJson(task.port, `/api/v3/sessions/${UNMATCHED}/transcript`);
    expect(transcript.text).toContain(BODY.reply);

    const frames = await readSse(task.port, '/api/v3/stream?since=0', { maxEvents: 2000, timeoutMs: 3000 });
    const stream = JSON.stringify(frames);
    expect(stream).toContain(UNMATCHED);
    expect(found(stream, NEEDLES)).toEqual([]);

    for (const args of [
      ['inspect', '--task', SLUG, '--json'],
      ['status', '--task', SLUG, '--json'],
      ['sessions', 'list', '--task', SLUG, '--all', '--json'],
      ['sessions', 'show', '--task', SLUG, '--session', UNMATCHED, '--events', '100'],
      ['sessions', 'show', '--task', SLUG, '--session', UNMATCHED, '--events', '100', '--json'],
      ['usage', '--task', SLUG, '--by', 'session', '--since', 'all', '--json'],
      ['usage', '--task', SLUG, '--by', 'tool', '--since', 'all', '--json'],
      ['errors', '--task', SLUG, '--json'],
      ['diagnostics', '--task', SLUG, '--out', join(task.root, 'diagnostics.json')],
    ]) {
      const run = await task.mcs(args);
      expect(run.code, `${args.join(' ')}: ${run.stderr}`).toBe(0);
      expect(found(`${run.stdout}${run.stderr}`, NEEDLES), args.join(' ')).toEqual([]);
    }
    expect(found(readFileSync(join(task.root, 'diagnostics.json'), 'utf8'), NEEDLES)).toEqual([]);
    const shown = await task.mcs(['sessions', 'show', '--task', SLUG, '--session', UNMATCHED, '--include-text']);
    expect(shown.stdout).toContain(BODY.reply);
  }, 120_000);

  it('DA-T-E-1 an export holds no body unless content is asked for; strict drops labels and summaries too', async () => {
    const { task } = seeded;
    const exportTo = async (name: string, ...flags: string[]): Promise<string> => {
      const out = join(task.root, name);
      const run = await task.mcs(['export', '--task', SLUG, '--out', out, ...flags]);
      expect(run.code, run.stderr).toBe(0);
      return readFileSync(out, 'utf8');
    };
    const standard = await exportTo('standard.ndjson');
    expect(found(standard, NEEDLES)).toEqual([]);
    expect(standard).toContain(KEPT_PREFIX);
    expect(standard).toContain(SUMMARY_MARK);

    const strict = await exportTo('strict.ndjson', '--redaction', 'strict');
    expect(found(strict, [...NEEDLES, KEPT_PREFIX, SUMMARY_MARK])).toEqual([]);
    expect(strict).toContain(UNMATCHED);

    const content = await exportTo('content.ndjson', '--include-content');
    expect(content).toContain(BODY.reply);
    expect(content).toContain(BODY.toolResult);
  }, 120_000);

  it('DA-T-PRIV-4 logs, audit files and error answers carry no request body, query value, search text or token', async () => {
    const { task } = seeded;
    const sent = {
      query: 'reqquery3b7d',
      search: 'reqsearch91af',
      path: 'reqpath5c02',
      body: 'reqbody8e4a',
      token: 'reqtoken2f6c',
    } as const;
    const needles = Object.values(sent);
    const credentials = { Authorization: `Bearer ${sent.token}`, Cookie: `mcs_session=${sent.token}` };
    const unknown = '00000000-0000-4000-8000-000000000000';
    const json = { 'Content-Type': 'application/json' };
    const nudge = '/api/v3/ingest/nudge';

    const requests: { path: string; opts?: Parameters<typeof httpRequest>[2] }[] = [
      { path: `/api/v3/sessions?state=${sent.query}` },
      { path: `/api/v3/sessions?sort=${sent.query}&q=${sent.search}` },
      { path: `/api/v3/sessions?nope=${sent.query}` },
      { path: `/api/v3/search/transcript?session=${unknown}&q=${sent.search}` },
      { path: `/api/v3/search/transcripts?q=${sent.search}&kinds=${sent.query}` },
      { path: `/api/v3/export?includeContent=${sent.query}` },
      { path: `/api/v3/sessions/${sent.path}` },
      { path: `/api/v3/sessions/${unknown}/transcript?agent=${sent.query}` },
      { path: `/api/v3/${sent.path}` },
      { path: `/api/v3/events/${sent.path}` },
      { path: nudge, opts: { method: 'POST', headers: json, body: JSON.stringify({ text: sent.body }) } },
      { path: nudge, opts: { method: 'POST', headers: json, body: `{${sent.body}` } },
      { path: nudge, opts: { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: sent.body } },
      { path: nudge, opts: { method: 'POST', headers: json, body: JSON.stringify({ text: sent.body.repeat(100) }) } },
      { path: '/api/v3/sessions', opts: { method: 'POST', headers: json, body: sent.body } },
      { path: '/api/v3/health', opts: { host: `${sent.token}.example` } },
      { path: '/api/v3/health', opts: { origin: `http://${sent.token}.example` } },
      { path: `/api/v3/sessions/${unknown}`, opts: { headers: credentials } },
    ];
    for (const { path, opts } of requests) {
      const reply = await httpRequest(task.port, path, opts);
      expect(reply.status, path).toBeGreaterThanOrEqual(400);
      expect(found(reply.body, needles), path).toEqual([]);
    }
    // a search that succeeds answers with its own words; the log and the error ring must not keep them
    const searched = await httpRequest(task.port, `/api/v3/search/transcripts?q=${sent.search}`, {
      headers: credentials,
    });
    expect(searched.status).toBe(200);

    const errors = await getJson(task.port, '/api/v3/errors?limit=200');
    expect(found(errors.text, [...needles, ...NEEDLES])).toEqual([]);

    const controlToken = readFileSync(join(task.ws, 'run', 'control.token'), 'utf8').trim();
    expect(controlToken.length).toBeGreaterThanOrEqual(16);
    // the stop flushes the log; the control token file goes with it
    const stopped = await task.mcs(['stop', '--task', SLUG]);
    expect(stopped.code, stopped.stderr).toBe(0);

    const written = [join(task.ws, 'logs'), join(task.ws, 'audit'), task.mcsHome];
    expect(scanFilesFor(written, [...needles, ...NEEDLES, controlToken])).toEqual([]);
    // the log did record the refused requests
    const lines = scanFilesFor([join(task.ws, 'logs')], ['http_request']);
    expect(lines.length).toBeGreaterThan(0);
  }, 120_000);
});
