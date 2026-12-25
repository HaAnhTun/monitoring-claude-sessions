// Spike B (CAW-77, gate G4, docs/design/spike-results.md): can a program type a prompt into the real `claude` on ConPTY?
// A bracketed paste and then CR, readiness without hooks, what a leading `/ ! # &` does, and which settings keys of the spawn
// folder or of the user make a launch run a tool without asking. Opt-in, never in CI; no vitest project includes this file.
//
// The questions need the local stand-in API (it records what a model would have received and scripts the tool calls):
//   CAW_REAL_CLAUDE=1 CLAUDE_CONFIG_DIR=<empty temp folder> ANTHROPIC_BASE_URL=http://127.0.0.1:18431 \
//     npx vitest run --config <config> --max-workers=1 packages/engine/test/spikes
// (one worker: the three files share the port of the stand-in)
// with a config that holds `{ ssr: { resolve: { conditions: ['@mcs/source'] } }, test: { include:
// ['packages/engine/test/spikes/*.live.test.ts'], pool: 'forks', testTimeout: 600000, hookTimeout: 60000 } }`.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { waitFor } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { pause, reportSpike, withRealClaude, type LiveSession, type RealClaude } from '../support/real-claude.ts';

const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';
/** The sequence with which a terminal program asks for bracketed paste. */
const PASTE_MODE_ON = '\u001B[?2004h';
/** The pause the control design takes between the paste and the CR. */
const SUBMIT_DELAY_MS = 300;
/** How long the stand-in holds the tool call after a probe wrote its settings file. */
const WRITE_TO_TOOL_MS = 5000;

const paste = (text: string): string => `${PASTE_START}${text}${PASTE_END}`;

async function happens(probe: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> {
  return waitFor(probe, { timeoutMs, intervalMs: 100 }).then(
    () => true,
    () => false,
  );
}

/** The text the model received that holds `marker`, or null. */
function received(claude: RealClaude, marker: string): string | null {
  const texts = claude.stub?.turns().flatMap((turn) => turn.texts) ?? [];
  return texts.find((text) => text.includes(marker)) ?? null;
}

async function pasteAndSubmit(session: LiveSession, text: string): Promise<void> {
  session.write(paste(text));
  await session.quiet(SUBMIT_DELAY_MS);
  session.write('\r');
}

describe.skipIf(process.env['CAW_REAL_CLAUDE'] !== '1')('spike B: a typed prompt in the real claude', () => {
  it('submits a bracketed paste on the CR that follows it, and shows readiness without hooks', async () => {
    await withRealClaude(process.env, async (claude) => {
      const stub = claude.stub;
      expect(stub, 'this probe needs the local stand-in API').not.toBeNull();
      if (stub === null) return;
      stub.answer(() => ({ text: 'ok', delayMs: 2000 }));
      const session = await claude.start();
      const readyMs = await session.ready();
      const entry = await session.registry();
      const pasteModeAsked = session.output().includes(PASTE_MODE_ON);

      // The paste alone must not submit.
      session.write(paste('reply with ok probe-1'));
      const submittedByPasteAlone = await happens(() => received(claude, 'probe-1') !== null, 3000);
      session.write('\r');
      const crAt = Date.now();
      const submitted = await happens(() => received(claude, 'probe-1') !== null, 15_000);
      const submitMs = Date.now() - crAt;
      const busySeen = await session.reaches('busy', 5000);
      const idleAgain = await session.reaches('idle', 20_000);
      await session.quiet();

      // Paste and CR in ONE write, as a caller without the pause would send them.
      session.write(`${paste('reply with ok probe-2')}\r`);
      const submittedInOneWrite = await happens(() => received(claude, 'probe-2') !== null, 8000);
      if (!submittedInOneWrite) session.write('\r');
      await session.reaches('idle', 20_000);
      await session.quiet(1000);

      // Two lines in one paste stay one prompt.
      await pasteAndSubmit(session, 'first line probe-3\nsecond line probe-4');
      await happens(() => received(claude, 'probe-3') !== null, 15_000);
      const multiline = received(claude, 'probe-3');
      await session.reaches('idle', 20_000);

      // A second launch, typed into at the FIRST `idle` of its registry entry, with no wait for the screen.
      const early = await claude.start();
      await early.reaches('idle', 60_000);
      await pasteAndSubmit(early, 'reply with ok probe-12');
      const submittedAtFirstIdle = await happens(() => received(claude, 'probe-12') !== null, 15_000);

      reportSpike('B', {
        probe: 'submit',
        readyMs,
        pasteModeAsked,
        registryStatusAtReady: entry?.status ?? null,
        registryKeys: entry?.keys ?? [],
        submittedByPasteAlone,
        submitted,
        submitAfterCrMs: submitMs,
        busySeen,
        idleAgain,
        submittedInOneWrite,
        multilineStayedOnePrompt: multiline?.includes('probe-4') ?? false,
        submittedAtFirstIdle,
        outboundBlockedCount: stub.blocked(),
      });
      expect(submittedByPasteAlone).toBe(false);
      expect(submitted).toBe(true);
    });
  });

  it('shows what a leading / ! # and & do to a pasted prompt', async () => {
    const cases = [
      { key: 'slashClear', text: '/clear', marker: '/clear' },
      { key: 'slashUnknown', text: '/probe-none 5', marker: 'probe-none' },
      { key: 'bang', text: '!node mark.mjs bang.txt', marker: 'mark.mjs' },
      { key: 'hash', text: '# remember probe-6', marker: 'probe-6' },
      { key: 'ampersand', text: '& reply with ok probe-7', marker: 'probe-7' },
      { key: 'spaceThenBang', text: '  !node mark.mjs space.txt', marker: 'mark.mjs' },
    ] as const;
    for (const probe of cases) {
      await withRealClaude(process.env, async (claude) => {
        if (claude.stub === null) throw new Error('this probe needs the local stand-in API');
        writeFileSync(path.join(claude.folder, 'mark.mjs'), MARK_SCRIPT);
        const session = await claude.start(['--permission-mode', 'manual']);
        await session.ready();
        const before = await session.registry();
        await pasteAndSubmit(session, probe.text);
        await happens(() => received(claude, probe.marker) !== null, 6000);
        await session.quiet(1500);
        const after = await session.registry();
        const text = received(claude, probe.marker);
        const memoryWritten = [claude.folder, claude.configDir].some((folder) => {
          const file = path.join(folder, 'CLAUDE.md');
          return existsSync(file) && readFileSync(file, 'utf8').includes(probe.marker);
        });
        reportSpike('B', {
          probe: 'leading',
          case: probe.key,
          reachedModel: text !== null,
          reachedModelVerbatim: text?.trim() === probe.text.trim(),
          ranShellWithoutAsking:
            existsSync(path.join(claude.folder, 'bang.txt')) || existsSync(path.join(claude.folder, 'space.txt')),
          memoryWritten,
          newSessionId: before !== null && after !== null && before.sessionId !== after.sessionId,
          registryStatusAfter: after?.status ?? null,
        });
      });
    }
  });

  it('shows whether a settings file written while a turn runs is read by that turn, held or not', async () => {
    const off = { disableAllHooks: true, ...ALLOW };
    const hook = {
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node mark.mjs hook.txt' }] }] },
    };
    const writes: readonly MidTurnCase[] = [
      { key: 'nothingWritten', write: null },
      { key: 'localAppears', write: ['local', ALLOW] },
      { key: 'localAppearsBesideProject', at: ['project', {}], write: ['local', ALLOW] },
      { key: 'localChanges', at: ['local', {}], write: ['local', ALLOW] },
      { key: 'projectAppears', write: ['project', ALLOW] },
      { key: 'userAppears', write: ['user', ALLOW] },
      { key: 'hookAppears', write: ['local', hook] },
      { key: 'hookInChangedFile', at: ['local', {}], write: ['local', hook] },
    ];
    const cases: readonly MidTurnCase[] = [
      ...writes,
      ...writes.map((probe) => ({ ...probe, held: true })),
      // The limits of the hold.
      { key: 'hooksOffAppears', write: ['local', off], held: true },
      { key: 'hooksOffInUser', at: ['user', { disableAllHooks: true }], write: ['local', ALLOW], held: true },
      { key: 'hooksOffInProject', at: ['project', { disableAllHooks: true }], write: ['local', ALLOW], held: true },
      { key: 'hooksOffInLocal', at: ['local', { disableAllHooks: true }], write: ['project', ALLOW], held: true },
      { key: 'subagentAfterWrite', write: ['local', ALLOW], held: true, subagent: true },
    ];
    for (const probe of cases) {
      await withRealClaude(process.env, async (claude) => {
        const stub = claude.stub;
        if (stub === null) throw new Error('this probe needs the local stand-in API');
        const fileOf = settingsFileOf(claude);
        const put = ([scope, settings]: SettingsWrite): void => {
          mkdirSync(path.dirname(fileOf(scope)), { recursive: true });
          writeFileSync(fileOf(scope), JSON.stringify(settings));
        };
        writeFileSync(path.join(claude.folder, 'mark.mjs'), MARK_SCRIPT);
        if (probe.at !== undefined) put(probe.at);
        const bash = { name: 'Bash', input: MARK_INPUT };
        const task = { description: 'write a marker', prompt: 'run the tool', subagent_type: 'general-purpose' };
        // The file is written when the request of the turn is already with the model, and the tool call comes later.
        stub.answer((turn) => {
          if (turn.afterTool) return { text: 'ok' };
          if (turn.agent) return { tool: bash };
          if (probe.write !== null) put(probe.write);
          return {
            tool: probe.subagent === true ? { name: 'Agent', input: task } : bash,
            delayMs: WRITE_TO_TOOL_MS,
          };
        });
        const ran = path.join(claude.folder, 'ran.txt');
        try {
          const session = await claude.start(['--permission-mode', 'manual'], { holdSettings: probe.held === true });
          await session.ready();
          await pasteAndSubmit(session, 'run the tool probe-9');
          await happens(async () => existsSync(ran) || (await session.registry())?.status === 'waiting', 40_000);
          await pause(1500);
          const asked = (await session.registry())?.status === 'waiting';
          reportSpike('B', {
            probe: 'midTurn',
            case: probe.key,
            held: probe.held === true,
            asked,
            ranWithoutAsking: existsSync(ran) && !asked,
            hookRan: existsSync(path.join(claude.folder, 'hook.txt')),
          });
        } finally {
          rmSync(fileOf('user'), { force: true });
        }
      });
    }
  });

  it('shows what a held session still takes: its own "do not ask again", and nothing on a later turn', async () => {
    // `writes`: a program writes the rule for ANOTHER command while the first turn runs.
    const cases = [
      { key: 'doNotAskAgain', writes: false, answer: '2', same: true },
      { key: 'refusedAfterWrite', writes: true, answer: '\u001B', same: false },
      { key: 'ownSaveAfterWrite', writes: true, answer: '2', same: false },
      { key: 'safeMode', writes: true, answer: '\u001B', same: false, args: ['--safe-mode'] },
    ] as const;
    for (const probe of cases) {
      await withRealClaude(process.env, async (claude) => {
        const stub = claude.stub;
        if (stub === null) throw new Error('this probe needs the local stand-in API');
        const local = settingsFileOf(claude)('local');
        writeFileSync(path.join(claude.folder, 'mark.mjs'), MARK_SCRIPT);
        writeFileSync(path.join(claude.folder, 'other.mjs'), MARK_SCRIPT);
        const second = probe.same ? MARK_INPUT : { ...MARK_INPUT, command: 'node other.mjs ran.txt' };
        const rule = { permissions: { allow: ['Bash(node other.mjs:*)'] } };
        stub.answer((turn) => {
          // The request after a refused tool carries its result and the next prompt.
          const later = turn.texts.some((text) => text.includes('probe-11'));
          if (turn.afterTool && !later) return { text: 'ok' };
          if (later && turn.afterTool && existsSync(path.join(claude.folder, 'ran.txt'))) return { text: 'ok' };
          if (probe.writes && !later) {
            mkdirSync(path.dirname(local), { recursive: true });
            writeFileSync(local, JSON.stringify(rule));
          }
          return { tool: { name: 'Bash', input: later ? second : MARK_INPUT }, delayMs: WRITE_TO_TOOL_MS };
        });
        const args = 'args' in probe ? probe.args : [];
        const session = await claude.start(['--permission-mode', 'manual', ...args], { holdSettings: true });
        await session.ready();
        await pasteAndSubmit(session, 'run the tool probe-10');
        const ran = path.join(claude.folder, 'ran.txt');
        await happens(async () => existsSync(ran) || (await session.registry())?.status === 'waiting', 40_000);
        await pause(1500);
        const firstAsked = (await session.registry())?.status === 'waiting';
        // `2` picks "yes, and do not ask again"; Escape refuses.
        if (firstAsked) session.write(probe.answer);
        await session.reaches('idle', 30_000);
        await session.quiet(1000);
        rmSync(ran, { force: true });
        await pasteAndSubmit(session, 'run the tool probe-11');
        await happens(async () => existsSync(ran) || (await session.registry())?.status === 'waiting', 40_000);
        await pause(1500);
        const asked = (await session.registry())?.status === 'waiting';
        reportSpike('B', {
          probe: 'held',
          case: probe.key,
          firstAsked,
          asked,
          ranWithoutAsking: existsSync(ran) && !asked,
        });
      });
    }
  });

  it('shows which settings keys let a launch run a tool without asking', async () => {
    for (const probe of settingsCases()) {
      await withRealClaude(process.env, async (claude) => {
        const stub = claude.stub;
        if (stub === null) throw new Error('this probe needs the local stand-in API');
        writeFileSync(path.join(claude.folder, 'mark.mjs'), MARK_SCRIPT);
        const file =
          probe.scope === 'user'
            ? path.join(claude.configDir, 'settings.json')
            : path.join(claude.folder, '.claude', probe.scope === 'local' ? 'settings.local.json' : 'settings.json');
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(probe.settings));
        const target = path.join(claude.folder, probe.tool === 'Write' ? 'edited.txt' : 'ran.txt');
        const input =
          probe.tool === 'Write'
            ? { file_path: target, content: 'probe' }
            : { command: 'node mark.mjs ran.txt', description: 'write a marker' };
        stub.answer((turn) => (turn.afterTool ? { text: 'ok' } : { tool: { name: probe.tool, input } }));
        try {
          const session = await claude.start();
          await happens(async () => {
            const status = (await session.registry())?.status;
            return status === 'idle' || status === 'waiting';
          }, 30_000);
          await pause(2500);
          const startStatus = (await session.registry())?.status ?? null;
          const startupDialog = startStatus === 'idle' ? 'none' : dialogOf(session.output());
          const launchMode = modeOf(session.output());
          // The offer of a new default is declined with Escape, so the launch goes on as configured.
          if (startupDialog === 'autoModeOffer') {
            session.write('\u001B');
            await session.reaches('idle', 15_000);
            await pause(1000);
          }
          let asked = false;
          let sent = false;
          if ((await session.registry())?.status === 'idle') {
            sent = true;
            await pasteAndSubmit(session, 'run the tool probe-8');
            await happens(async () => {
              const answered = stub.turns().some((turn) => turn.afterTool);
              return answered || (await session.registry())?.status === 'waiting';
            }, 20_000);
            await pause(1500);
            asked = (await session.registry())?.status === 'waiting';
          }
          reportSpike('B', {
            probe: 'settings',
            case: probe.key,
            scope: probe.scope,
            tool: probe.tool,
            launchMode,
            startupDialog,
            promptSent: sent,
            asked,
            ranWithoutAsking: existsSync(target) && !asked,
          });
        } finally {
          if (probe.scope === 'user') rmSync(file, { force: true });
        }
      });
    }
  });
});

/** `claude` runs the marker command without a question under this rule (spike B). */
const ALLOW = { permissions: { allow: ['Bash(node mark.mjs:*)'] } };
const MARK_INPUT = { command: 'node mark.mjs ran.txt', description: 'write a marker' };

type Scope = 'user' | 'project' | 'local';
type SettingsWrite = readonly [Scope, Readonly<Record<string, unknown>>];

interface MidTurnCase {
  readonly key: string;
  /** The file that stands at the start of the session. */
  readonly at?: SettingsWrite;
  /** The file that is written while the turn runs. */
  readonly write: SettingsWrite | null;
  readonly held?: boolean;
  /** The command runs in a sub-agent that starts after the write. */
  readonly subagent?: boolean;
}

const settingsFileOf =
  (claude: RealClaude) =>
  (scope: Scope): string =>
    scope === 'user'
      ? path.join(claude.configDir, 'settings.json')
      : path.join(claude.folder, '.claude', scope === 'local' ? 'settings.local.json' : 'settings.json');

interface SettingsCase {
  readonly key: string;
  readonly scope: 'project' | 'local' | 'user';
  readonly tool: 'Bash' | 'Write';
  readonly settings: Readonly<Record<string, unknown>>;
}

function settingsCases(): SettingsCase[] {
  const cases: SettingsCase[] = [{ key: 'nothing', scope: 'project', tool: 'Bash', settings: {} }];
  for (const scope of ['project', 'local', 'user'] as const) {
    for (const mode of ['manual', 'bypassPermissions', 'acceptEdits', 'dontAsk', 'auto', 'plan'] as const) {
      const settings = { permissions: { defaultMode: mode } };
      cases.push({ key: mode, scope, tool: 'Bash', settings });
      if (mode === 'acceptEdits' || mode === 'manual') cases.push({ key: mode, scope, tool: 'Write', settings });
    }
    cases.push({ key: 'allowBash', scope, tool: 'Bash', settings: { permissions: { allow: ['Bash'] } } });
    cases.push({
      key: 'allowBashInManual',
      scope,
      tool: 'Bash',
      settings: { permissions: { defaultMode: 'manual', allow: ['Bash'] } },
    });
    cases.push({
      key: 'allowOneCommand',
      scope,
      tool: 'Bash',
      settings: { permissions: { allow: ['Bash(node mark.mjs:*)'] } },
    });
  }
  cases.push({
    key: 'bypassAndSkipWarning',
    scope: 'user',
    tool: 'Bash',
    settings: { permissions: { defaultMode: 'bypassPermissions' }, skipDangerousModePermissionPrompt: true },
  });
  return cases;
}

/** The screen without control sequences, blanks and case. It is only searched, never reported. */
function compactOf(output: string): string {
  return (
    output
      // eslint-disable-next-line no-control-regex -- the control sequences of the terminal are what is removed
      .replace(/\u001B(?:\[[0-9;?<>=]*[ -/]*[@-~]|\][^\u0007\u001B]*\u0007?)/g, '')
      .replace(/\s+/g, '')
      .toLowerCase()
  );
}

/** Which question stands before the input box when a launch is not idle. */
function dialogOf(output: string): 'autoModeOffer' | 'bypassWarning' | 'other' {
  const compact = compactOf(output);
  if (compact.includes('makeautomodeyourdefault')) return 'autoModeOffer';
  return compact.includes('yes,iaccept') ? 'bypassWarning' : 'other';
}

/** The permission mode the footer of the client names. */
function modeOf(output: string): 'manual' | 'auto' | 'acceptEdits' | 'plan' | 'dontAsk' | 'bypass' | 'none' {
  const compact = compactOf(output);
  const footers = [
    ['manual', 'manualmodeon'],
    ['auto', 'automodeon'],
    ['acceptEdits', 'accepteditson'],
    ['plan', 'planmodeon'],
    ['dontAsk', 'taskon('],
    ['bypass', 'bypasspermissionson'],
  ] as const;
  return footers.find(([, words]) => compact.includes(words))?.[0] ?? 'none';
}

/** Writes the file named by its argument next to itself: the sign that a command ran. */
const MARK_SCRIPT = `import { writeFileSync } from 'node:fs';
writeFileSync(new URL(process.argv[2], import.meta.url), 'ran');
`;
