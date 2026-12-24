// Spike D (CAW-77, docs/design/spike-results.md): what the registry of the real `claude` says (status and stamp) while a
// permission dialog is open and while the approved tool runs, and what the Stop hook counts in `background_tasks` for a background
// shell (a dev server) and for a background agent. Opt-in, never in CI; no vitest project includes this file. It needs the local
// stand-in API, which scripts the tool calls; spike-b-prompt.live.test.ts says how to run.
//
// The hooks are installed in the settings of the throw-away folder. They append the payload to a file in that folder, which goes
// with it; only key names, the event words and counts are reported.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { waitFor } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { pause, reportSpike, withRealClaude, type RealClaude } from '../support/real-claude.ts';

const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';
const HOOK_EVENTS = ['PermissionRequest', 'Notification', 'PostToolUse', 'Stop', 'SubagentStop'] as const;
const LONG_TOOL_MS = 12_000;
/** The mode in which every action is asked about (a launch of this claude version may default to `auto`). */
const MANUAL_MODE = ['--permission-mode', 'manual'] as const;

const HOOK_SCRIPT = `import { appendFileSync } from 'node:fs';
let text = '';
process.stdin.on('data', (chunk) => (text += chunk));
process.stdin.on('end', () => {
  const payload = JSON.parse(text);
  appendFileSync(new URL('hooks.jsonl', import.meta.url), JSON.stringify({ at: Date.now(), payload }) + '\\n');
});
`;
/** Runs long enough to be looked at, then ends by itself. */
const LONG_SCRIPT = `setTimeout(() => {}, ${String(LONG_TOOL_MS)});\n`;
/** A stand-in for a dev server; it also ends by itself, should a kill ever miss it. */
const SERVER_SCRIPT = `setInterval(() => {}, 1000);\nsetTimeout(() => process.exit(0), 90000);\n`;

interface HookLine {
  readonly at: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A line the hook script above wrote. */
function hookLine(line: string): HookLine {
  const value: unknown = JSON.parse(line);
  const entry = record(value) ? value : {};
  const payload = entry['payload'];
  return { at: Number(entry['at']), payload: record(payload) ? payload : {} };
}

function installHooks(claude: RealClaude): () => HookLine[] {
  writeFileSync(path.join(claude.folder, 'hook.mjs'), HOOK_SCRIPT);
  const command = `node "${path.join(claude.folder, 'hook.mjs').replaceAll('\\', '/')}"`;
  const hooks = Object.fromEntries(HOOK_EVENTS.map((event) => [event, [{ hooks: [{ type: 'command', command }] }]]));
  mkdirSync(path.join(claude.folder, '.claude'), { recursive: true });
  writeFileSync(path.join(claude.folder, '.claude', 'settings.local.json'), JSON.stringify({ hooks }));
  const log = path.join(claude.folder, 'hooks.jsonl');
  return () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map(hookLine)
      : [];
}

/** A word of the client, or `unlisted` for a text that is not one: the report never takes free text. */
const word = (value: unknown): string | null =>
  typeof value !== 'string' ? null : /^[A-Za-z_ -]{1,40}$/.test(value) ? value : 'unlisted';

const of = (lines: HookLine[], event: string): HookLine[] =>
  lines.filter((line) => line.payload['hook_event_name'] === event);

/** The entries of `background_tasks` of a Stop payload: how many, of which types, in which states. */
function backgroundOf(line: HookLine | undefined): Record<string, unknown> {
  const tasks = line?.payload['background_tasks'];
  const entries = Array.isArray(tasks) ? tasks.filter(record) : [];
  return {
    fieldPresent: Array.isArray(tasks),
    taskCount: entries.length,
    types: entries.map((entry) => word(entry['type'])),
    states: entries.map((entry) => word(entry['status'])),
    entryKeys: [...new Set(entries.flatMap((entry) => Object.keys(entry)))].sort(),
  };
}

describe.skipIf(process.env['CAW_REAL_CLAUDE'] !== '1')(
  'spike D: the registry and the hooks of the real claude',
  () => {
    it('records status and stamp at a permission dialog and during the approved long tool', async () => {
      await withRealClaude(process.env, async (claude) => {
        const stub = claude.stub;
        expect(stub, 'this probe needs the local stand-in API').not.toBeNull();
        if (stub === null) return;
        const hooks = installHooks(claude);
        writeFileSync(path.join(claude.folder, 'long.mjs'), LONG_SCRIPT);
        stub.answer((turn) =>
          turn.afterTool
            ? { text: 'ok' }
            : { tool: { name: 'Bash', input: { command: 'node long.mjs', description: 'a long tool' } } },
        );
        const session = await claude.start(MANUAL_MODE);
        await session.ready();
        session.write(`${PASTE_START}run the long tool probe-9${PASTE_END}`);
        await session.quiet(400);
        session.write('\r');

        const request = await waitFor(() => of(hooks(), 'PermissionRequest')[0], {
          what: 'the PermissionRequest hook',
          timeoutMs: 30_000,
        });
        const waitingSeen = await session.reaches('waiting', 10_000);
        // Long enough for the delayed permission notification of the client.
        await waitFor(() => of(hooks(), 'Notification').length > 0, { timeoutMs: 12_000 }).catch(() => false);
        const atDialog = await session.registry();
        const notification = of(hooks(), 'Notification')[0];

        const approvedAt = Date.now();
        session.write('\r');
        const busySeen = await session.reaches('busy', 8000);
        // Well inside the run of the long tool: the output never settles while the spinner turns.
        await pause(4000);
        const duringTool = await session.registry();
        const toolStillRunning = of(hooks(), 'PostToolUse').length === 0;
        await waitFor(() => of(hooks(), 'Stop').length > 0, { timeoutMs: 60_000, what: 'the Stop hook' });
        await session.reaches('idle', 20_000);
        const atStop = await session.registry();

        const since = (stamp: number | null | undefined, from: number): number | null =>
          typeof stamp === 'number' ? stamp - from : null;
        reportSpike('D', {
          probe: 'permission',
          waitingSeen,
          statusAtDialog: atDialog?.status ?? null,
          waitingFor: word(atDialog?.waitingFor),
          dialogStampAfterRequestMs: since(atDialog?.statusUpdatedAtMs, request.at),
          notificationType:
            typeof notification?.payload['notification_type'] === 'string'
              ? notification.payload['notification_type']
              : null,
          notificationAfterRequestMs: since(notification?.at, request.at),
          busySeenAfterApproval: busySeen,
          statusDuringTool: duringTool?.status ?? null,
          toolStillRunning,
          toolStampAfterRequestMs: since(duringTool?.statusUpdatedAtMs, request.at),
          toolStampAfterApprovalMs: since(duringTool?.statusUpdatedAtMs, approvedAt),
          statusAfterStop: atStop?.status ?? null,
          stopBackground: backgroundOf(of(hooks(), 'Stop')[0]),
        });
        expect(of(hooks(), 'Stop').length).toBeGreaterThan(0);
      });
    });

    for (const kind of ['shell', 'agent'] as const) {
      it(`counts a background ${kind} at Stop`, async () => {
        await withRealClaude(process.env, async (claude) => {
          const stub = claude.stub;
          expect(stub, 'this probe needs the local stand-in API').not.toBeNull();
          if (stub === null) return;
          const hooks = installHooks(claude);
          writeFileSync(path.join(claude.folder, 'server.mjs'), SERVER_SCRIPT);
          const tool =
            kind === 'shell'
              ? {
                  name: 'Bash',
                  input: { command: 'node server.mjs', description: 'a dev server', run_in_background: true },
                }
              : {
                  name: 'Agent',
                  input: {
                    description: 'a background agent',
                    prompt: 'wait here agent-probe-10',
                    subagent_type: 'general-purpose',
                    run_in_background: true,
                  },
                };
          let started = false;
          stub.answer((turn) => {
            if (turn.texts.some((text) => text.includes('agent-probe-10')) && turn.agent) return { hold: true };
            if (turn.afterTool || started) return { text: 'ok' };
            started = true;
            return { tool };
          });
          const session = await claude.start(MANUAL_MODE);
          await session.ready();
          session.write(`${PASTE_START}start it in the background probe-11${PASTE_END}`);
          await session.quiet(400);
          session.write('\r');
          const dialog = await session.reaches('waiting', 15_000);
          if (dialog) {
            await pause(2000);
            session.write('\r');
          }
          await waitFor(() => of(hooks(), 'Stop').length > 0, { timeoutMs: 60_000, what: 'the Stop hook' });
          await pause(3000);
          const atStop = await session.registry();
          reportSpike('D', {
            probe: 'background',
            case: kind,
            asked: dialog,
            entryFound: atStop !== null,
            statusAfterStop: word(atStop?.statusWord),
            statusKnownToTheProduct: atStop !== null && atStop.status !== null,
            stopBackground: backgroundOf(of(hooks(), 'Stop')[0]),
            subagentStopCount: of(hooks(), 'SubagentStop').length,
          });
        });
      });
    }
  },
);
