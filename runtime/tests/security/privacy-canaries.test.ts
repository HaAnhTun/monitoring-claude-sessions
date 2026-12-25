// SEC-23 (05 section 4.10, the canary matrix): one full run on a Claude home seeded with a canary of every kind (ingest with the
// real hook handler, API reads, session and instance search, export, backup, CLI reads, MCP tool calls), then every file the
// monitor wrote and everything it said is scanned. Each place has the list of the canaries it may hold; a failure names the
// place and the canary. The label of a session is its first prompt, so the prompt canary is the one that metadata may carry.
// Text that a person asked for (transcript routes, `--include-text`, `export --include-content`) may hold the bodies.
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { CLI_NAME } from '@mcs/shared';
import { LOG_FIELD_NAMES, openSqlite, projectFolderName } from '@mcs/engine';
import { CANARY, TranscriptBuilder, scanFilesFor, scanForCanaries, waitFor, writeRegistryEntry } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { enableHooks, forward, hookSource, spoolEnvelopes, watchTranscriptsIn } from '../isolation/_hooks.ts';
import { MAY_REFUSE, getJson, pathsOfKind, routePlan, settled } from '../isolation/_data.ts';
import { killMcpServers, startMcp } from './_mcp.ts';
import { START_TIMEOUT_MS, closeAll, initTask, startTask, type TaskHome } from './_server.ts';

const SLUG = 'demo';
const SESSION = 'ab3cab3c-0000-4000-8000-0000000000a1';

type Kind = keyof typeof CANARY;
const KINDS = Object.keys(CANARY) as Kind[];

/** What a place may hold. */
const NOTHING: readonly Kind[] = [];
/** Metadata: the label of the session. */
const LABEL: readonly Kind[] = ['prompt'];
/** A transcript somebody asked to read. */
const TEXT: readonly Kind[] = ['prompt', 'toolResult', 'thinking'];
/** A transcript somebody asked to export: thinking is left out of an export. */
const CONTENT: readonly Kind[] = ['prompt', 'toolResult'];

interface Said {
  readonly place: string;
  readonly text: string;
  readonly allowed: readonly Kind[];
}

/** Everything the run heard: API bodies, CLI stdout and stderr, MCP frames. */
const said: Said[] = [];
let task: TaskHome;
let exportsDir: string;

const found = (text: string): Kind[] => KINDS.filter((kind) => text.includes(CANARY[kind]));

function hear(place: string, text: string, allowed: readonly Kind[]): void {
  said.push({ place, text, allowed });
}

async function cli(args: readonly string[], allowed: readonly Kind[], codes: readonly number[] = [0]): Promise<string> {
  const run = await task.mcs(args);
  const place = `${CLI_NAME} ${args.join(' ')}`;
  expect(codes, `${place}: ${run.stderr}`).toContain(run.code);
  hear(`stdout of ${place}`, run.stdout, allowed);
  hear(`stderr of ${place}`, run.stderr, NOTHING);
  return run.stdout;
}

async function api(path: string, allowed: readonly Kind[], mayRefuse = false): Promise<string> {
  const reply = await getJson(task.port, path);
  if (!mayRefuse) expect(reply.status, `${path}: ${reply.text}`).toBe(200);
  hear(`GET ${path}`, reply.text, allowed);
  return reply.text;
}

function transcript(dir: string): void {
  const b = new TranscriptBuilder({
    sessionId: SESSION,
    cwd: forward(join(dir, 'FIXTURE-cwd')),
    startMs: Date.now() - 600_000,
  });
  b.user(CANARY.prompt);
  b.raw({
    type: 'assistant',
    sessionId: SESSION,
    timestamp: new Date(Date.now() - 500_000).toISOString(),
    uuid: 'ab3cab3c-0000-4000-8000-000000000001',
    message: {
      id: 'msg_canary_thinking',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'thinking', thinking: CANARY.thinking, signature: CANARY.thinking }],
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const ok = b.toolUse('Bash', { command: 'echo FIXTURE' });
  b.toolResult(ok, {
    content: CANARY.toolResult,
    toolUseResult: { stdout: CANARY.toolResult, stderr: CANARY.toolResult, interrupted: false },
  });
  const failed = b.toolUse('Write', { file_path: 'FIXTURE/out.txt', content: 'FIXTURE' });
  b.toolResult(failed, { isError: true, content: CANARY.toolResult });
  b.attachment('hook_success', { content: CANARY.attachment, stdout: CANARY.attachment, stderr: CANARY.attachment });
  b.attachment('structured_output', { data: { note: CANARY.attachment } });
  b.assistant({ messageId: 'msg_canary_reply', text: 'FIXTURE reply', stop: 'end_turn' });
  b.write(join(dir, `${SESSION}.jsonl`));
}

/** The hook events with a body in a field the handler must drop; the handler holds the messaging token in its environment. */
async function fireHooks(dir: string): Promise<void> {
  const env = { ...task.env };
  delete env['CAW_HOOK_DISABLE'];
  delete env['MCS_HOOK_DISABLE'];
  const source = hookSource(task.env, dir, SESSION);
  const tool = { tool_name: 'Bash', tool_input: { command: 'echo FIXTURE' }, tool_use_id: 'toolu_canary_hook_1' };
  const events = [
    ['UserPromptSubmit', { prompt: CANARY.prompt }],
    ['PostToolUse', { ...tool, tool_response: { stdout: CANARY.toolResult, stderr: CANARY.toolResult } }],
    ['PostToolUseFailure', { ...tool, error: `Exit code 1\n${CANARY.toolResult}` }],
    ['PostCompact', { compact_summary: CANARY.attachment }],
    ['Stop', { last_assistant_message: CANARY.thinking }],
  ] as const;
  for (const [event, extra] of events) await source.fire(event, extra, env);
  await waitFor(() => spoolEnvelopes({ dir: task.ws }).length === events.length, { what: 'every hook line spooled' });
  await waitFor(
    () => {
      const db = openSqlite(join(task.ws, 'data', 'monitor.db'), {
        readonly: true,
        fileMustExist: true,
        timeoutMs: 5000,
      });
      try {
        const row = db.prepare<{ n: number }>("SELECT count(*) AS n FROM events WHERE hook_event = 'Stop'").get();
        return (row?.n ?? 0) > 0;
      } finally {
        db.close();
      }
    },
    { what: 'the hook events in the database', timeoutMs: 60_000, intervalMs: 250 },
  );
}

async function apiReads(): Promise<void> {
  const events = await api('/api/v3/events?limit=1', LABEL);
  const { items } = JSON.parse(events) as { items: { id: number }[] };
  const plan = routePlan({ sessionId: SESSION, agentId: 'none', eventId: items[0]?.id ?? 1, workItemId: 1 });
  for (const { route, path } of pathsOfKind(plan, 'metadata')) {
    // the export route answers metadata only, so its lines may hold the label as every other one
    await api(path, LABEL, MAY_REFUSE.has(route));
  }
  const window = await api(`/api/v3/sessions/${SESSION}/transcript`, TEXT);
  expect(window).toContain(CANARY.toolResult);

  // the query: a search says it back in its own answer and nowhere else
  const echo: readonly Kind[] = [...TEXT, 'query'];
  await api(`/api/v3/search/transcript?session=${SESSION}&q=${CANARY.query}`, echo);
  await api(`/api/v3/search/transcripts?q=${CANARY.query}&range=all`, echo);
  await api(`/api/v3/sessions?q=${CANARY.query}&range=all&includeUnmatched=1`, [...LABEL, 'query']);
  await api(`/api/v3/sessions?state=${CANARY.query}`, ['query'], true);
  await api('/api/v3/errors?limit=200', NOTHING);
}

async function cliReads(): Promise<void> {
  const scope = ['--task', SLUG];
  for (const args of [
    ['inspect', ...scope, '--json'],
    ['sessions', 'list', ...scope, '--all'],
    ['sessions', 'list', ...scope, '--all', '--json'],
    ['sessions', 'show', ...scope, '--session', SESSION, '--events', '100'],
    ['sessions', 'show', ...scope, '--session', SESSION, '--events', '100', '--json'],
    ['usage', ...scope, '--by', 'session', '--since', 'all', '--json'],
    ['events', ...scope, '--since', '0', '--kind', 'all', '--json'],
    ['discover', '--json'],
  ]) {
    await cli(args, LABEL);
  }
  for (const args of [
    ['status', ...scope, '--json'],
    ['usage', ...scope, '--by', 'tool', '--since', 'all', '--json'],
    ['errors', ...scope, '--json'],
    ['diagnostics', ...scope, '--out', join(exportsDir, 'diagnostics.json')],
  ]) {
    await cli(args, NOTHING);
  }
  await cli(['doctor', ...scope, '--json'], NOTHING, [0, 1]);
  await cli(['verify-completion', ...scope, '--session', SESSION, '--json'], LABEL, [0, 1]);
  await cli(['sessions', 'show', ...scope, '--session', CANARY.query], ['query'], [1, 2]);
  const shown = await cli(['sessions', 'show', ...scope, '--session', SESSION, '--include-text'], TEXT);
  expect(shown).toContain(CANARY.toolResult);

  await cli(['export', ...scope, '--out', join(exportsDir, 'standard.ndjson')], NOTHING);
  await cli(['export', ...scope, '--out', join(exportsDir, 'strict.ndjson'), '--redaction', 'strict'], NOTHING);
  await cli(['export', ...scope, '--out', join(exportsDir, 'content.ndjson'), '--include-content'], NOTHING);
  await cli(['backup', ...scope, '--label', 'FIXTURE canary run'], NOTHING);
}

async function mcpCalls(): Promise<void> {
  const { client } = await startMcp({ repo: task.repo, env: task.env, cwd: task.root });
  for (const [name, args] of [
    ['mcs_instance_status', {}],
    ['mcs_overview', { range: 'all', includeUnmatched: true }],
    ['mcs_list_sessions', { all: true }],
    ['mcs_get_session', { session: SESSION }],
    ['mcs_usage', { by: 'session', since: 'all' }],
    ['mcs_errors', {}],
    ['mcs_alerts', {}],
    ['mcs_verify_completion', { session: SESSION }],
    // refusals: nothing of the request comes back
    ['mcs_list_sessions', { state: CANARY.query }],
    ['mcs_verify_completion', { label: CANARY.query }],
  ] as const) {
    await client.call(name, args);
  }
  await client.request('tools/call', { name: 'mcs_search_transcripts', arguments: { q: CANARY.query } });
  const { stdout, stderr } = await client.close();
  hear(`stdout of ${CLI_NAME} mcp`, stdout, LABEL);
  hear(`stderr of ${CLI_NAME} mcp`, stderr, NOTHING);
}

/** Every entry of the workspace that is not under `data/`, then those of `data/` that are neither the database nor a backup. */
function otherFiles(): string[] {
  const data = join(task.ws, 'data');
  return [
    ...readdirSync(task.ws)
      .filter((name) => name !== 'data')
      .map((name) => join(task.ws, name)),
    ...readdirSync(data)
      .filter((name) => !name.startsWith('monitor.db') && name !== 'backups' && name !== 'spool')
      .map((name) => join(data, name)),
  ];
}

const databaseFiles = (): string[] =>
  readdirSync(join(task.ws, 'data'))
    .filter((name) => name.startsWith('monitor.db'))
    .map((name) => join(task.ws, 'data', name));

/** The hits of a scan of the workspace and the per-user folder, each place with what it may hold. */
function scanMonitorFiles(): { file: string; canary: string }[] {
  return [
    ...scanForCanaries(databaseFiles(), LABEL),
    ...scanForCanaries([join(task.ws, 'data', 'backups')], LABEL),
    ...scanForCanaries([join(task.ws, 'data', 'spool'), join(task.ws, 'logs'), join(task.ws, 'audit')], NOTHING),
    ...scanForCanaries([...otherFiles(), task.mcsHome], NOTHING),
  ];
}

let whileRunning: { file: string; canary: string }[];
let walSeen = false;

beforeAll(async () => {
  task = await initTask('sec-canaries', (_root, env) => {
    // the most talkative log, and the token a hook process or the monitor could pick up from its environment
    env['MCS_LOG_LEVEL'] = 'debug';
    env['CLAUDE_CODE_MESSAGING_TOKEN'] = CANARY.envToken;
  });
  exportsDir = join(task.root, 'exports');
  mkdirSync(exportsDir);
  writeRegistryEntry(task.claudeHome, { pid: process.pid, sessionId: SESSION }, { keyDecoy: true });
  const dir = join(task.claudeHome, 'projects', projectFolderName(task.repo).name);
  const workspace = { slug: SLUG, dir: task.ws, mcs: (args: readonly string[]) => task.mcs(args) };
  await watchTranscriptsIn(workspace, dir);
  await cli(
    ['configure', '--task', SLUG, '--set', 'include_unmatched=true', '--reason', 'FIXTURE canary run'],
    NOTHING,
  );
  enableHooks(workspace);
  transcript(dir);

  await startTask(task);
  await settled(task.port, [SESSION]);
  await fireHooks(dir);
  await settled(task.port, [SESSION]);

  await apiReads();
  await cliReads();
  await mcpCalls();
  // the write-ahead log is there only while the server is
  walSeen = databaseFiles().some((file) => file.endsWith('-wal'));
  whileRunning = scanMonitorFiles();
  await cli(['stop', '--task', SLUG], NOTHING);
}, 4 * START_TIMEOUT_MS);

afterAll(async () => {
  await killMcpServers();
  await closeAll();
}, START_TIMEOUT_MS);

describe('the canary matrix (SEC-23)', () => {
  it('has every canary of a transcript on disk where the monitor read it', () => {
    const hits = scanFilesFor([task.claudeHome], Object.values(CANARY));
    expect([...new Set(hits.map((hit) => hit.needle))].sort()).toEqual(
      [CANARY.prompt, CANARY.toolResult, CANARY.thinking, CANARY.attachment, CANARY.key].sort(),
    );
  });

  it('keeps the database, the spool, the logs, the audit and every other file to what each may hold', () => {
    expect(walSeen).toBe(true);
    expect(whileRunning).toEqual([]);
    expect(scanMonitorFiles()).toEqual([]);
    // the places are not empty ones: the label is in the database and in the backup, the log and the audit have lines
    for (const place of [databaseFiles(), [join(task.ws, 'data', 'backups')]]) {
      expect(scanFilesFor(place, [CANARY.prompt]).length).toBeGreaterThan(0);
    }
    expect(scanFilesFor([join(task.ws, 'logs')], ['http_request']).length).toBeGreaterThan(0);
    expect(scanFilesFor([join(task.ws, 'audit')], ['FIXTURE canary run']).length).toBeGreaterThan(0);
  });

  it('keeps each export and the diagnostics bundle to what it may hold', () => {
    const scan = (name: string, allowed: readonly Kind[]) => scanForCanaries([join(exportsDir, name)], allowed);
    expect(scan('standard.ndjson', LABEL)).toEqual([]);
    expect(scan('strict.ndjson', NOTHING)).toEqual([]);
    expect(scan('content.ndjson', CONTENT)).toEqual([]);
    expect(scan('diagnostics.json', NOTHING)).toEqual([]);
    expect(found(readFileSync(join(exportsDir, 'standard.ndjson'), 'utf8'))).toEqual(['prompt']);
    expect(found(readFileSync(join(exportsDir, 'content.ndjson'), 'utf8'))).toEqual(['prompt', 'toolResult']);
  });

  it('says in every API answer, command output and MCP frame only what that place may say', () => {
    const leaks = said.flatMap(({ place, text, allowed }) =>
      found(text)
        .filter((kind) => !allowed.includes(kind))
        .map((canary) => ({ place, canary })),
    );
    expect(leaks).toEqual([]);
    expect(said.length).toBeGreaterThan(80);
  });

  it('writes log lines of allow-listed fields with plain values only', () => {
    const allowed = new Set<string>(['ts', 'level', ...LOG_FIELD_NAMES]);
    const logs = join(task.ws, 'logs');
    const lines = readdirSync(logs)
      .filter((name) => name.startsWith('runtime.log'))
      .flatMap((name) => readFileSync(join(logs, name), 'utf8').split('\n'))
      .filter((line) => line !== '');
    expect(lines.length).toBeGreaterThan(0);
    const odd = lines.flatMap((line) =>
      Object.entries(JSON.parse(line) as Record<string, unknown>).filter(
        ([name, value]) =>
          !allowed.has(name) || (name !== 'ts' && typeof value === 'string' && !/^[\w.:/@-]{0,128}$/.test(value)),
      ),
    );
    expect(odd).toEqual([]);
  });
});
