// A raw newline-delimited JSON-RPC client of `mcs mcp`, written here so that no SDK code decides what a test sees: it starts
// the built CLI, writes one request per line, keeps every byte of stdout and stderr and ends the server by closing its stdin.
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CLI_NAME } from '@mcs/shared';
import { waitFor } from '@mcs/testkit';

const CLI = fileURLToPath(new URL('../../packages/cli/dist/main.js', import.meta.url));
const ANSWER_TIMEOUT_MS = 60_000;

export interface RpcReply {
  readonly jsonrpc: string;
  readonly id: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
}

export interface McpClient {
  request(method: string, params?: Record<string, unknown>): Promise<RpcReply>;
  /** `tools/call`, the parsed envelope of the one text block of its result. */
  call(name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  /** Closes stdin, waits for the exit and returns everything the server wrote. */
  close(): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

export interface ToolAnswer {
  readonly isError: boolean;
  readonly text: string;
  readonly envelope: Record<string, unknown>;
}

export interface McpStart {
  readonly repo: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly includeText?: boolean;
}

const running = new Set<ChildProcess>();

/** Ends every server a failed test left behind and resolves when they are gone; for `afterAll`, before the temp roots go. */
export async function killMcpServers(): Promise<void> {
  await Promise.all(
    [...running].map(
      (child) =>
        new Promise<void>((resolve) => {
          child.once('close', () => {
            resolve();
          });
          child.kill();
        }),
    ),
  );
}

/** Starts `mcs mcp` for the task `demo` of `repo` and runs the `initialize` exchange. */
export async function startMcp(start: McpStart): Promise<{ client: McpClient; initialize: RpcReply }> {
  const flags = start.includeText === true ? ['--include-text'] : [];
  const child = spawn(process.execPath, [CLI, 'mcp', '--task', 'demo', '--repo', start.repo, ...flags], {
    cwd: start.cwd,
    env: { ...start.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  running.add(child);

  const out: Buffer[] = [];
  const err: Buffer[] = [];
  const replies = new Map<number, RpcReply>();
  let pending = '';
  child.stdout.on('data', (chunk: Buffer) => {
    out.push(chunk);
    const lines = `${pending}${chunk.toString('utf8')}`.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (line === '') continue;
      const reply = JSON.parse(line) as RpcReply;
      replies.set(reply.id, reply);
    }
  });
  child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
  child.stdin.on('error', () => undefined);
  const exited = new Promise<number | null>((resolve) => {
    child.once('close', (code) => {
      running.delete(child);
      resolve(code);
    });
  });

  let nextId = 0;
  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const request: McpClient['request'] = (method, params = {}) => {
    const id = (nextId += 1);
    send({ id, method, params });
    return waitFor(() => replies.get(id), {
      what: `the answer to ${method} of ${CLI_NAME} mcp`,
      timeoutMs: ANSWER_TIMEOUT_MS,
      intervalMs: 10,
    });
  };

  const client: McpClient = {
    request,
    async call(name, args = {}) {
      const reply = await request('tools/call', { name, arguments: args });
      if (reply.result === undefined) throw new Error(`mcp: ${name} was refused: ${JSON.stringify(reply.error)}`);
      const { content, isError } = reply.result as { content: { type: string; text: string }[]; isError?: boolean };
      if (content.length !== 1 || content[0]?.type !== 'text') throw new Error(`mcp: ${name}: not one text block`);
      const { text } = content[0];
      return { isError: isError === true, text, envelope: JSON.parse(text) as Record<string, unknown> };
    },
    async close() {
      child.stdin.end();
      const code = await exited;
      return { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') };
    },
  };

  const initialize = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'sec-suite', version: '0.0.0' },
  });
  send({ method: 'notifications/initialized' });
  return { client, initialize };
}
