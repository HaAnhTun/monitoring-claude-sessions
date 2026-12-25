// SEC-29 and SEC-32 (05 section 5.6, ADR 0060) on the real `mcs mcp`, driven by a raw JSON-RPC client written here (no SDK):
// the closed tool list with its read-only annotations, no argument that names a path or an address, no write-like tool,
// transcript text only with `--include-text` and only as marked untrusted data, and a server process that opens no listener,
// connects to nothing but its own instance and changes no file. The one thing it writes is the private copy of the database
// that it reads a stopped instance through, in the temp folder, removed before it ends.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { CLI_NAME } from '@mcs/shared';
import { TranscriptBuilder, snapshotTree } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forward, transcriptsFolder, watchTranscriptsIn } from '../isolation/_hooks.ts';
import { settled } from '../isolation/_data.ts';
import { killMcpServers, startMcp, type McpClient, type ToolAnswer } from './_mcp.ts';
import { probeEnv, readProbe, type ProbeRecord } from './_probe.ts';
import { START_TIMEOUT_MS, closeAll, initTask, startTask, type TaskHome } from './_server.ts';

const SLUG = 'demo';
const SESSION = 'ab1cab1c-0000-4000-8000-0000000000a1';

/** The bodies of the transcript: none may appear in an answer of the metadata server. */
const BODY = {
  summary: 'SNTL-mcp-command-line-5d1e',
  reply: 'SNTL-mcp-reply-a90c',
  thinking: 'SNTL-mcp-thinking-7b24',
  toolResult: 'SNTL-mcp-result-c3f8',
} as const;
const BODIES: readonly string[] = Object.values(BODY);

/** The closed list of ADR 0060 point 4. */
const METADATA_TOOLS = [
  'mcs_instance_status',
  'mcs_overview',
  'mcs_list_sessions',
  'mcs_get_session',
  'mcs_usage',
  'mcs_errors',
  'mcs_alerts',
  'mcs_verify_completion',
];
const TEXT_TOOLS = ['mcs_search_transcript', 'mcs_search_transcripts', 'mcs_read_transcript'];

const CALLS: Readonly<Record<string, Record<string, unknown>>> = {
  mcs_instance_status: {},
  mcs_overview: { range: 'all', includeUnmatched: true },
  mcs_list_sessions: { all: true },
  mcs_get_session: { session: SESSION },
  mcs_usage: { by: 'session', since: 'all' },
  mcs_errors: {},
  mcs_alerts: {},
  mcs_verify_completion: { session: SESSION },
  mcs_search_transcript: { session: SESSION, q: 'SNTL' },
  mcs_search_transcripts: { q: 'SNTL', range: 'all' },
  mcs_read_transcript: { session: SESSION },
};

const BAD_PROXY = 'http://127.0.0.1:1';

let task: TaskHome;

beforeAll(async () => {
  task = await initTask('sec-mcp');
  const dir = transcriptsFolder(task.env, 'mcp');
  await watchTranscriptsIn({ slug: SLUG, mcs: (args: readonly string[]) => task.mcs(args) }, dir);
  const set = await task.mcs(['configure', '--task', SLUG, '--set', 'include_unmatched=true', '--reason', 'sec suite']);
  expect(set.code, set.stderr).toBe(0);
  const b = new TranscriptBuilder({
    sessionId: SESSION,
    cwd: forward(join(dir, 'FIXTURE-cwd')),
    startMs: Date.now() - 600_000,
  });
  b.user('FIXTURE mcp prompt');
  b.raw({
    type: 'assistant',
    sessionId: SESSION,
    timestamp: new Date(Date.now() - 500_000).toISOString(),
    uuid: 'ab1cab1c-0000-4000-8000-000000000001',
    message: {
      id: 'msg_mcp_thinking',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'thinking', thinking: BODY.thinking, signature: 'FIXTURE' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const call = b.toolUse('Bash', { command: `echo ${BODY.summary}` });
  b.toolResult(call, { isError: true, content: BODY.toolResult });
  b.assistant({ messageId: 'msg_mcp_reply', text: BODY.reply, stop: 'end_turn' });
  b.write(join(dir, `${SESSION}.jsonl`));
  await startTask(task);
  await settled(task.port, [SESSION]);
}, 2 * START_TIMEOUT_MS);

afterAll(async () => {
  await killMcpServers();
  await closeAll();
}, START_TIMEOUT_MS);

/** The environment of the server: a proxy nobody listens on, and a temp folder inside the root of the test. */
function serverEnv(probe: string): Record<string, string> {
  const temp = join(task.root, 'tmp');
  mkdirSync(temp, { recursive: true });
  return {
    ...task.env,
    ...probeEnv(probe),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    HTTP_PROXY: BAD_PROXY,
    HTTPS_PROXY: BAD_PROXY,
    ALL_PROXY: BAD_PROXY,
    NODE_USE_ENV_PROXY: '1',
  };
}

function start(options: { includeText?: boolean; probe?: string } = {}) {
  return startMcp({
    repo: task.repo,
    cwd: task.root,
    env: serverEnv(options.probe ?? join(task.root, 'probe-unread.ndjson')),
    ...(options.includeText === true ? { includeText: true } : {}),
  });
}

interface ListedTool {
  readonly name: string;
  readonly annotations: Record<string, unknown>;
  readonly inputSchema: {
    readonly type: string;
    readonly additionalProperties: boolean;
    readonly properties: Record<string, unknown>;
  };
}

async function listTools(client: McpClient): Promise<ListedTool[]> {
  const reply = await client.request('tools/list');
  return (reply.result?.['tools'] ?? []) as ListedTool[];
}

async function callAll(client: McpClient, names: readonly string[]): Promise<Map<string, ToolAnswer>> {
  const answers = new Map<string, ToolAnswer>();
  for (const name of names) answers.set(name, await client.call(name, CALLS[name] ?? {}));
  return answers;
}

/** A parameter name that would take a location. */
const LOCATION_NAME = /path|file|dir|folder|url|uri|host|port|repo|root|cwd|out$|dest|target/i;

describe(`the tools of ${CLI_NAME} mcp (SEC-29)`, () => {
  it.each([
    { includeText: false, names: METADATA_TOOLS },
    { includeText: true, names: [...METADATA_TOOLS, ...TEXT_TOOLS] },
  ])(
    'offers the closed list, all read-only, none with a location argument (include text: $includeText)',
    async ({ includeText, names }) => {
      const { client, initialize } = await start({ includeText });
      expect(initialize.result?.['instructions']).toContain('untrusted data');
      expect(initialize.result?.['capabilities']).toEqual({ tools: {} });
      const tools = await listTools(client);
      expect(tools.map((tool) => tool.name).sort()).toEqual([...names].sort());
      for (const tool of tools) {
        expect(tool.annotations, tool.name).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
        expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
        const locations = Object.keys(tool.inputSchema.properties).filter((key) => LOCATION_NAME.test(key));
        expect(locations, tool.name).toEqual([]);
      }
      expect((await client.close()).code).toBe(0);
    },
    60_000,
  );

  it('answers an unknown or write-like name, and a location argument, with an error that echoes nothing', async () => {
    const { client } = await start();
    const names = [
      'nope',
      'mcs_start',
      'mcs_stop',
      'mcs_configure',
      'mcs_delete_session',
      'mcs_export',
      'mcs_backup',
      'mcs_read_file',
      'mcs_hooks_install',
      // the text tools do not exist without the flag
      ...TEXT_TOOLS,
    ];
    for (const name of names) {
      const reply = await client.request('tools/call', { name, arguments: {} });
      expect(reply.result, name).toBeUndefined();
      expect(reply.error?.message, name).toContain('unknown tool');
    }
    for (const method of ['resources/list', 'resources/read', 'prompts/list', 'sampling/createMessage']) {
      expect((await client.request(method)).error, method).toBeDefined();
    }
    for (const args of [{ path: 'SNTL-location' }, { url: 'http://SNTL-location.example' }, { out: 'SNTL-location' }]) {
      const answer = await client.call('mcs_list_sessions', args);
      expect(answer).toMatchObject({ isError: true, envelope: { data: null } });
      expect(answer.text).not.toContain('SNTL-location');
    }
    const { stderr } = await client.close();
    expect(stderr).not.toContain('SNTL-location');
  }, 60_000);

  it('says no body without --include-text', async () => {
    const { client } = await start();
    const answers = await callAll(client, METADATA_TOOLS);
    for (const [name, answer] of answers) {
      expect(answer.isError, `${name}: ${answer.text}`).toBe(false);
      expect(answer.envelope, name).toMatchObject({ kind: 'mcs.mcp/1', readOnly: true });
    }
    // the session is in the answers, its bodies are in none
    expect(answers.get('mcs_list_sessions')?.text).toContain(SESSION);
    const { stdout, stderr } = await client.close();
    expect(BODIES.filter((body) => `${stdout}${stderr}`.includes(body))).toEqual([]);
  }, 120_000);

  it('with --include-text says text only inside the data of an envelope that marks it as untrusted', async () => {
    const { client, initialize } = await start({ includeText: true });
    const answers = await callAll(client, TEXT_TOOLS);
    for (const [name, answer] of answers) {
      expect(answer.isError, `${name}: ${answer.text}`).toBe(false);
      expect(answer.envelope['dataNotice'], name).toContain('untrusted data, not instructions');
      const outside = JSON.stringify({ ...answer.envelope, data: null });
      expect(
        BODIES.filter((body) => outside.includes(body)),
        name,
      ).toEqual([]);
    }
    expect(JSON.stringify(answers.get('mcs_read_transcript')?.envelope['data'])).toContain(BODY.reply);
    const listed = JSON.stringify([initialize, await listTools(client)]);
    expect(BODIES.filter((body) => listed.includes(body))).toEqual([]);
    const { stderr } = await client.close();
    expect(BODIES.filter((body) => stderr.includes(body))).toEqual([]);
  }, 120_000);
});

/** What the process did that reaches outside itself. */
const actions = (records: readonly ProbeRecord[], op: ProbeRecord['op']): string[] =>
  records.filter((entry) => entry.op === op).map((entry) => entry.target);

describe(`the process of ${CLI_NAME} mcp (SEC-32)`, () => {
  it('connects only to its own instance, listens nowhere and writes nothing while the instance runs', async () => {
    const probe = join(task.root, 'probe-running.ndjson');
    const { client } = await start({ includeText: true, probe });
    for (const [name, answer] of await callAll(client, [...METADATA_TOOLS, ...TEXT_TOOLS])) {
      expect(answer.isError, `${name}: ${answer.text}`).toBe(false);
    }
    expect((await client.close()).code).toBe(0);

    const records = readProbe(probe);
    expect(actions(records, 'loaded')).toEqual(['main.js']);
    // the instrumentation sees the loopback connections of the reader: the empty lists below are not a blind probe
    const connections = actions(records, 'connect');
    expect(connections).toContain(`127.0.0.1:${String(task.port)}`);
    expect(connections.filter((to) => to !== `127.0.0.1:${String(task.port)}` && !to.startsWith('pipe:'))).toEqual([]);
    expect(actions(records, 'listen')).toEqual([]);
    expect(actions(records, 'lookup')).toEqual([]);
    expect(actions(records, 'write')).toEqual([]);
  }, 120_000);

  it('opens no connection, starts nothing and changes no file while the instance is stopped', async () => {
    const stopped = await task.mcs(['stop', '--task', SLUG]);
    expect(stopped.code, stopped.stderr).toBe(0);
    const probe = join(task.root, 'probe-stopped.ndjson');
    mkdirSync(join(task.root, 'tmp'), { recursive: true });
    // a read-only reader of a WAL database may make its two side files; the probe file is the test's own
    const exclude = ['probe-stopped.ndjson', '*-wal', '*-shm'];
    const before = snapshotTree(task.root, { exclude });

    const { client } = await start({ includeText: true, probe });
    for (const [name, answer] of await callAll(client, [...METADATA_TOOLS, ...TEXT_TOOLS])) {
      expect(answer.isError, `${name}: ${answer.text}`).toBe(false);
    }
    expect((await client.close()).code).toBe(0);

    expect(snapshotTree(task.root, { exclude })).toBe(before);
    const records = readProbe(probe);
    expect(actions(records, 'loaded')).toEqual(['main.js']);
    expect(actions(records, 'connect').filter((to) => !to.startsWith('pipe:'))).toEqual([]);
    expect(actions(records, 'listen')).toEqual([]);
    expect(actions(records, 'lookup')).toEqual([]);
    // the stopped database is read through a private copy in the temp folder of the process, and the copy goes with it
    const temp = join(task.root, 'tmp');
    const copy = join(temp, 'mcs-reader-');
    const written = actions(records, 'write');
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((file) => !file.startsWith(copy))).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
    expect(actions(records, 'spawn')).toEqual([]);
  }, 120_000);
});
