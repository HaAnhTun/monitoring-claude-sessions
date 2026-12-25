// The control plane (design 5.12, ADR 0116 to 0118): what a person does with agent control, and the nine typed operations of a
// program that holds a grant. It joins the grant store, the switch, the audit, the notes, the turn watcher and the prompt
// sequence; it has no HTTP and no UI. Every agent operation starts with the same questions (the switch is on, the grant lives,
// it has the verb, the session is in its scope) and ends with one audit line.
//
// Rules that hold here, beyond those of `submit.ts`:
//   - nothing is created, typed or interrupted once a drain has begun;
//   - a session is typed into only when the monitor observed it as ready, its launch does not act without asking and the
//     settings files of its folder are those the person saw when they made the grant (or the person ticked that on the grant);
//     a session that the plane starts also refuses a settings file that changes while it runs,
//     and nothing stands unsent in its input box as far as that can be known: no person typed, and
//     no prompt of the plane stalled, after the last prompt that was sent from that box;
//   - Pause, revoke, take over and a drain stop a prompt under way: no further byte of it is written;
//   - nothing here logs a name, a folder, a prompt, a note or a bearer.
import {
  toIsoTime,
  type Clock,
  type ControlCreateGrantBody,
  type ControlMode,
  type ControlNoteBody,
  type ControlPromptBody,
  type ControlPromptResponse,
  type ControlResultResponse,
  type ControlSessionView,
  type ControlSpawnBody,
  type ControlSpawnResponse,
  type ControlVerb,
  type ControlView,
  type ControlWaitQuery,
  type ControlWaitResponse,
  type ControlWhoamiResponseSchema,
  type ControlAuditLine,
  type GrantView,
} from '@mcs/shared';
import type { z } from 'zod';

import type { Logger } from '../log/logger.ts';
import { hostPlatform, type HostPlatform } from '../platform/host.ts';
import { launchHooksOffFlags, launchSafety, type HooksOffFlag } from '../terminal/command.ts';
import { TerminalError } from '../terminal/errors.ts';
import { folderKey } from '../terminal/folder.ts';
import type { TerminalService } from '../terminal/manager.ts';
import type { PasteMode, TerminalSession } from '../terminal/types.ts';
import { createControlAudit, type AuditEvent, type AuditOptions } from './audit.ts';
import { budgetError } from './budgets.ts';
import { ControlError, type ControlErrorDetail } from './errors.ts';
import { folderLabel, realFolder, resolveSpawnFolder, type FolderPort, type FolderRealpath } from './folder-scope.ts';
import { createGrantStore, type GrantPrincipal, type GrantVerdict } from './grants.ts';
import { readHooksOff, readLaunchSettings, readSettingsMarks, type LaunchSettingsRequest } from './launch-settings.ts';
import { createLineage, type StartedBy } from './lineage.ts';
import { createControlMode } from './mode.ts';
import type { RegistryStatusProbe } from './monitor-adapter.ts';
import { NODE_CONTROL_TIMERS, type ControlTimers, type LinkPort, type MonitorPort } from './monitor-port.ts';
import { createNoteStore } from './notes.ts';
import { encodePrompt } from './prompt-encoder.ts';
import { VERIFIED_PROMPT_PROFILE, type PromptProfile } from './prompt-profile.ts';
import type { Readiness } from './readiness.ts';
import { isPrompt, readResult } from './result.ts';
import { submitPrompt, type SubmitTarget } from './submit.ts';
import { STALL_POLL_MS, STALL_TIMEOUT_MS, humanIsActive } from './timing.ts';
import { createTurnWatcher, type SubmittedTurn } from './turn-watcher.ts';
import { buildControlView } from './view.ts';

/** The word of each flag of `terminal.args` that turns hooks off, in the details of a refusal. */
const HOOKS_OFF_ISSUES: Readonly<Record<HooksOffFlag, string>> = {
  '--bare': 'bare_flag',
  '--safe-mode': 'safe_mode_flag',
};
/** How long `spawn` waits for the new session to be ready for its prompt. */
export const SPAWN_READY_MS = 60_000;
/** At most one ESC per session in this time: two at an idle prompt may open a menu. */
export const INTERRUPT_SPACING_MS = 3000;
/** Expiry, the fall-back of the switch and the counted audit lines are looked at this often between requests. */
const SWEEP_MS = 5000;
/** The end of a transcript that is read for the last prompt sent from the input box; a longer turn hides it. */
const SENT_ENTRIES = 400;
const SENT_TEXT_CHARS = 200;
/** What a command of the client printed is recorded like a prompt, and nobody sent it. */
const CLIENT_OUTPUT_RE = /^<(?:bash|local-command)-(?:stdout|stderr)>/;
/** A record of the prompt that was just typed can be stamped a little after its sequence ended. */
const RECORD_LAG_MS = 2000;
const MAX_LISTED = 64;
const ESC = '\u001b';
const PERMISSION_MODE_FLAG = '--permission-mode';

/** What the plane needs of the terminals: `create` goes through the host, so that the new terminal is linked. */
export interface PlaneTerminals {
  /** `holdSettings`: the session keeps the settings it starts with (ADR 0137). */
  create(folder: string, options: { readonly holdSettings: boolean }): Promise<{ readonly name: string }>;
  get(name: string): TerminalSession | undefined;
  liveCount(): number;
  kill(name: string): Promise<boolean>;
  onChange: TerminalService['onChange'];
}

export interface ControlPlaneDeps {
  readonly clock: Clock;
  readonly logger: Pick<Logger, 'info'>;
  /** The audit file lives below it. */
  readonly instanceDir: string;
  /** The Claude home of the children: its user settings decide whether a session asks before it acts. */
  readonly claudeHome: string;
  readonly terminals: PlaneTerminals;
  /** `terminal.maxSessions` and `terminal.args`. */
  readonly config: { readonly maxSessions: number; readonly args: readonly string[] };
  readonly linker: LinkPort;
  readonly monitor: MonitorPort;
  readonly folders: FolderPort;
  readonly registryStatus: RegistryStatusProbe;
  // ---- seams; production passes none of them
  readonly profile?: PromptProfile;
  readonly timers?: ControlTimers;
  readonly platform?: HostPlatform;
  readonly realpath?: FolderRealpath;
  readonly readSettings?: LaunchSettingsRequest['readText'];
  readonly appendAudit?: AuditOptions['appendFile'];
}

export type ControlWhoami = z.infer<typeof ControlWhoamiResponseSchema>;

/** The operations of one grant. Every one throws a `ControlError`, or the `TerminalError` of the terminal service. */
export interface ControlAgent {
  whoami(): Promise<ControlWhoami>;
  ls(): Promise<{ sessions: ControlSessionView[] }>;
  spawn(body: ControlSpawnBody): Promise<ControlSpawnResponse>;
  prompt(name: string, body: ControlPromptBody): Promise<ControlPromptResponse>;
  wait(name: string, query: ControlWaitQuery, signal: AbortSignal): Promise<ControlWaitResponse>;
  result(name: string, query: { readonly turn: string }, signal: AbortSignal): Promise<ControlResultResponse>;
  interrupt(name: string): Promise<{ name: string; sent: boolean; reason: 'sent' | 'idle' }>;
  kill(name: string): Promise<{ name: string }>;
  note(name: string, body: ControlNoteBody): Promise<{ name: string; expiresAt: string }>;
}

export interface ControlPlane {
  // ---- a person in the app window
  view(): ControlView;
  /** `listener` runs when the mode, a grant, a note, a controlled session or the last prompt of one changes. */
  subscribe(listener: () => void): () => void;
  setMode(mode: 'on' | 'off'): Promise<ControlView>;
  pause(): ControlView;
  resume(): Promise<ControlView>;
  createScriptGrant(input: ControlCreateGrantBody): Promise<{ grant: GrantView; bearer: string }>;
  revoke(id: string): { id: string };
  takeOver(name: string): { name: string; grants: number };
  audit(limit: number): Promise<{ lines: ControlAuditLine[]; total: number }>;
  // ---- a program with a grant
  verify(header: string | undefined): GrantVerdict;
  mode(): ControlMode;
  agent(principal: GrantPrincipal): ControlAgent;
  // ---- the control channel and the instance
  status(): { mode: ControlMode; grants: number };
  /** The grant that started a session, or null. */
  startedBy(name: string): StartedBy | null;
  accessCodeMinted(): void;
  /** From now on nothing is started or typed, and every wait ends. Idempotent. */
  beginDrain(): void;
  start(): Promise<void>;
  /** Revokes everything, ends every wait and writes the rest of the audit. Idempotent. */
  stop(): Promise<void>;
}

/** What a repeated key answers without typing again. */
type Kept = { readonly answer: ControlPromptResponse } | { readonly stalled: ControlError };

const isKept = (value: unknown): value is Kept =>
  typeof value === 'object' && value !== null && ('answer' in value || 'stalled' in value);

/** What an operation tells the audit besides its outcome. */
interface Trace {
  session: string | null;
  bytes: number | null;
  fp: string | null;
  /** Something was done: a process started, or bytes reached a terminal. A failure after that is its own line. */
  acted: boolean;
}

function outcomeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code.toLowerCase();
  }
  return 'failed';
}

/** The refusal of a session that is not ready, in the words of the API. */
function notReady(readiness: Exclude<Readiness['readiness'], 'ready'>): ControlError {
  if (readiness === 'busy') return new ControlError('session_busy');
  if (readiness === 'blocked') return new ControlError('session_blocked');
  return new ControlError(readiness === 'ended' ? 'terminal_not_found' : 'not_observable');
}

const epoch = (iso: string | null | undefined): number => {
  const ms = Date.parse(iso ?? '');
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
};

/** The session as the prompt sequence writes to it: a lease writes nothing once `stopped` says so. */
function guardedTarget(session: TerminalSession, stopped: () => boolean, wrote: () => void): SubmitTarget {
  return {
    pasteMode: () => session.pasteMode(),
    lastHumanInputAt: () => session.lastHumanInputAt(),
    beginControlWrite() {
      const lease = session.beginControlWrite();
      if (lease === null) return null;
      return {
        write: (data) => {
          const written = !stopped() && lease.write(data);
          if (written) wrote();
          return written;
        },
        end: () => {
          lease.end();
        },
      };
    },
  };
}

export function createControlPlane(deps: ControlPlaneDeps): ControlPlane {
  const { clock, logger, terminals, linker, monitor, config, registryStatus } = deps;
  const profile = deps.profile ?? VERIFIED_PROMPT_PROFILE;
  const timers = deps.timers ?? NODE_CONTROL_TIMERS;
  const platform = deps.platform ?? hostPlatform;

  const audit = createControlAudit({
    dir: deps.instanceDir,
    clock,
    ...(deps.appendAudit === undefined ? {} : { appendFile: deps.appendAudit }),
  });
  const grants = createGrantStore({ clock, isOn: () => mode.state().mode === 'on' });
  const notes = createNoteStore({ clock });
  const lineage = createLineage();
  const listeners = new Set<() => void>();
  const mode = createControlMode({
    clock,
    audit,
    grants,
    onChange: () => {
      logger.info('control.mode', { code: mode.state().mode });
      notify();
    },
  });
  const watcher = createTurnWatcher({ clock, timers, monitor, linker, terminals, profile });

  /** Terminals with a prompt of the plane under way. */
  const typing = new Set<string>();
  /**
   * Since when something of a prompt sequence may stand in the input box: the text of a stalled prompt, or keys of a person
   * that arrived while the sequence ran.
   */
  const unsentSince = new Map<string, number>();
  /** When the last prompt of the plane that started a turn was submitted, per terminal. */
  const sentAt = new Map<string, number>();
  const escAt = new Map<string, number>();
  /** The waits under way, with the grant they belong to. */
  const waits = new Map<AbortController, string>();
  let sequence = 0;
  let draining = false;
  let stopped = false;
  let sweeper: ReturnType<ControlTimers['setTimeout']> | null = null;
  /**
   * New sessions would start without permission prompts, or could not be held to their settings, as far as the flags and the
   * user settings say: the person has something to tick.
   */
  let launchUnprompted = true;

  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // a listener that throws must not stop the others, nor the operation that told them
      }
    }
  }

  const record = (event: AuditEvent): void => {
    // Never rejects; no operation waits for the disk after its effect.
    void audit.record(event);
  };

  const endWaits = (matches: (grantId: string) => boolean): void => {
    for (const [controller, grantId] of [...waits]) {
      if (matches(grantId)) controller.abort(new ControlError('control_disabled'));
    }
  };

  /** Per grant, the fingerprints of the settings files of its folders when the person made it. */
  const seenSettings = new Map<string, ReadonlyMap<string, string | null>>();
  grants.onRevoked((grant, reason) => {
    seenSettings.delete(grant.id);
    endWaits((grantId) => grantId === grant.id);
    notes.removeByGrant(grant.id);
    if (reason === 'expired') record({ verb: 'grant_expire', outcome: 'ok', grant });
    logger.info('control.grant', { phase: reason });
    notify();
  });
  grants.onTakenOver((name) => {
    watcher.cancelFor(name, new ControlError('taken_over'));
  });
  grants.onAuthFailure(() => {
    record({ verb: 'auth', outcome: 'grant_required' });
  });
  audit.onFailure(notify);
  const offTerminals = terminals.onChange((change) => {
    if (change.type !== 'ended') return;
    const { name } = change.session;
    grants.sessionEnded(name);
    lineage.forget(name);
    unsentSince.delete(name);
    sentAt.delete(name);
    escAt.delete(name);
    notify();
  });

  // ---- the launch -------------------------------------------------------------------------------------------------------

  const namesMode = config.args.some(
    (arg) => arg === PERMISSION_MODE_FLAG || arg.startsWith(`${PERMISSION_MODE_FLAG}=`),
  );

  const settingsOf = (folder: string): LaunchSettingsRequest => ({
    claudeHome: deps.claudeHome,
    folder,
    ...(deps.readSettings === undefined ? {} : { readText: deps.readSettings }),
  });

  /**
   * Why a session started in `folder` would act without asking: a flag or a settings file says so, or nothing names a mode at
   * all, and the measured client then starts in `auto` mode (spike B). Empty when it asks. Each cause is a fixed word for the
   * place (a settings scope or `terminal.args`) and one for the reason: no path and no value of a file.
   */
  async function unpromptedCauses(folder: string): Promise<ControlErrorDetail[]> {
    const report = await readLaunchSettings(settingsOf(folder));
    const causes: ControlErrorDetail[] = report.findings.map(({ scope, issue }) => ({
      path: `settings.${scope}`,
      issue,
    }));
    if (launchSafety(config.args).bypassesPermissions) {
      causes.unshift({ path: 'terminal.args', issue: 'permissive_flag' });
    }
    // With a finding already there, a file that was not understood may be the one that names the mode.
    if (!namesMode && !report.modeSet && report.findings.length === 0) {
      causes.push({ path: 'settings', issue: 'no_mode' });
    }
    return causes;
  }

  /** The fingerprints of the settings files that a session of `folder` reads; the user file is the same for every folder. */
  async function marksOf(folder: string): Promise<(readonly [string, string | null])[]> {
    const marks = await readSettingsMarks(settingsOf(folder));
    const key = folderKey(folder, platform);
    return marks.map(([file, mark]) => [file === 'user' ? file : `${key}\n${file}`, mark] as const);
  }

  /**
   * Why the hook that holds a child to its settings would not run in `folder` (ADR 0137): a flag of `terminal.args` or a
   * settings file. Empty when it runs. Fixed words only, as for `unpromptedCauses`.
   */
  async function hooksOffCauses(folder: string): Promise<ControlErrorDetail[]> {
    const flags = launchHooksOffFlags(config.args).map((flag) => ({
      path: 'terminal.args',
      issue: HOOKS_OFF_ISSUES[flag],
    }));
    const findings = await readHooksOff(settingsOf(folder));
    return [...flags, ...findings.map(({ scope, issue }) => ({ path: `settings.${scope}`, issue }))];
  }

  async function refreshLaunch(): Promise<void> {
    // The Claude home stands for a folder with no project settings of its own.
    launchUnprompted =
      (await unpromptedCauses(deps.claudeHome)).length > 0 || (await hooksOffCauses(deps.claudeHome)).length > 0;
  }

  async function assertLaunch(grantId: string, folder: string): Promise<void> {
    if (grants.view(grantId).allowUnpromptedChildren) return;
    const causes = await unpromptedCauses(folder);
    if (causes.length > 0) throw new ControlError('spawn_launch_unsafe', causes);
    // What a program wrote into a settings file after the person made the grant opens nothing (ADR 0137).
    const marks = await marksOf(folder);
    const seen = seenSettings.get(grantId);
    if (marks.some(([file, mark]) => (seen?.get(file) ?? null) !== mark)) {
      throw new ControlError('spawn_launch_unsafe', [{ path: 'settings', issue: 'changed_since_grant' }]);
    }
  }

  /**
   * A child is held to the settings it starts with by a hook (ADR 0137). Where hooks are off the hold would not work, and a
   * file written while a turn runs would be read: such a child needs the tick of the person.
   */
  async function assertHoldable(folder: string): Promise<void> {
    const causes = await hooksOffCauses(folder);
    if (causes.length > 0) throw new ControlError('spawn_launch_unsafe', causes);
  }

  // ---- the questions of every operation -----------------------------------------------------------------------------------

  const guard = (grantId: string, verb: ControlVerb, name?: string): void => {
    mode.assertOn();
    grants.authorize(grantId, verb, name);
  };

  const assertRunning = (): void => {
    if (draining) throw new TerminalError('SHUTTING_DOWN');
  };

  const sessionOf = (name: string): TerminalSession => {
    const session = terminals.get(name);
    if (session === undefined) throw new ControlError('terminal_not_found');
    return session;
  };

  const requireProfile = (): void => {
    if (profile.verifiedAt === null) throw new ControlError('prompt_unverified');
  };

  function encode(text: string, pasteMode: PasteMode) {
    const encoded = encodePrompt(text, { pasteMode, profile });
    if (!encoded.ok) throw new ControlError('prompt_invalid', [{ path: 'text', issue: encoded.issue }]);
    return encoded;
  }

  async function underGrant<T>(
    grantId: string,
    signal: AbortSignal,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    waits.set(controller, grantId);
    try {
      return await work(AbortSignal.any([signal, controller.signal]));
    } finally {
      waits.delete(controller);
    }
  }

  async function audited<T>(
    principal: GrantPrincipal,
    verb: AuditEvent['verb'],
    session: string | null,
    work: (trace: Trace) => Promise<T>,
  ): Promise<T> {
    const trace: Trace = { session, bytes: null, fp: null, acted: false };
    const line = (outcome: string): void => {
      const { acted, ...seen } = trace;
      const grant = { id: principal.grantId, label: principal.label };
      // A refused call did nothing: it is counted, so that a loop of them cannot push the other lines out.
      record({ verb, outcome, grant, ...seen, refused: outcome !== 'ok' && !acted });
    };
    try {
      const value = await work(trace);
      line('ok');
      return value;
    } catch (error) {
      line(outcomeOf(error));
      throw error;
    }
  }

  // ---- typing -------------------------------------------------------------------------------------------------------------

  /**
   * Since when the input box of a terminal can hold what nobody sent: the newest prompt that was sent from it, by the plane
   * or as far as the window of the transcript shows, or the link when that is later. Only a sent prompt shows that the box was
   * emptied. What a running turn records, and a turn that something else started, leave typed text where it is.
   */
  async function emptiedAt(name: string): Promise<number> {
    const link = linker.link(name);
    // The plane knows its own prompts: a long turn can push their record out of the window.
    const known = Math.max(epoch(link?.since), sentAt.get(name) ?? Number.NEGATIVE_INFINITY);
    const sessionId = link?.sessionId ?? null;
    if (sessionId === null) return known;
    try {
      const window = await monitor.window(
        {
          sessionId,
          agent: 'main',
          after: -1,
          limit: SENT_ENTRIES,
          textChars: SENT_TEXT_CHARS,
          skipInjected: true,
          skipRelayed: true,
        },
        new AbortController().signal,
      );
      const sent = window?.events.findLast((entry) => isPrompt(entry) && !CLIENT_OUTPUT_RE.test(entry.text ?? ''));
      return Math.max(known, epoch(sent?.t));
    } catch {
      // No transcript to go by.
      return known;
    }
  }

  /**
   * Whether the input box may hold text that nobody sent. A prompt typed on top of it would be one with it, and after a `!`
   * of a person it would run as a shell command (spike B). The screen is not read: keys that are newer than the last sent
   * prompt count as unsent. So keys that only answered a dialog block too, until a prompt is sent from the box.
   */
  async function unsentInput(name: string, session: TerminalSession): Promise<boolean> {
    const typed = Math.max(
      session.lastHumanInputAt() ?? Number.NEGATIVE_INFINITY,
      unsentSince.get(name) ?? Number.NEGATIVE_INFINITY,
    );
    return typed !== Number.NEGATIVE_INFINITY && typed > (await emptiedAt(name));
  }

  async function typePrompt(
    grantId: string,
    name: string,
    text: string,
    trace: Trace,
  ): Promise<{ token: string; submittedAt: string }> {
    // Again for the prompt of a spawn: the grant may have ended, or a person taken the session, while it started.
    assertRunning();
    guard(grantId, 'prompt', name);
    const session = sessionOf(name);
    const encoded = encode(text, session.pasteMode());
    const bytes = Buffer.byteLength(encoded.text, 'utf8');
    const fingerprint = audit.fingerprint(encoded.text);
    trace.bytes = bytes;
    trace.fp = fingerprint;
    if (typing.has(name)) throw new ControlError('session_busy');
    typing.add(name);
    try {
      await assertLaunch(grantId, session.info().cwd);
      const { readiness } = watcher.evaluate(name).readiness;
      if (readiness !== 'ready') throw notReady(readiness);
      if (humanIsActive(session.lastHumanInputAt(), clock.now())) throw new ControlError('human_active');
      if (await unsentInput(name, session)) {
        throw new ControlError('human_active', [{ path: 'session', issue: 'unsent_input' }]);
      }
      // The switch, the grant and the drain can have changed while the files were read.
      assertRunning();
      guard(grantId, 'prompt', name);
      const reservation = grants.reservePrompt(grantId, name, bytes);
      sequence = (sequence + 1) % 1_000_000;
      const turn: SubmittedTurn = {
        token: `pt_${String(sequence)}_${fingerprint}`,
        submittedAt: clock.now(),
        fingerprint,
        baseline: watcher.baseline(name),
      };
      const stop: { reason: unknown } = { reason: null };
      const target = guardedTarget(
        session,
        () => {
          try {
            assertRunning();
            guard(grantId, 'prompt', name);
            return false;
          } catch (error) {
            stop.reason = error;
            return true;
          }
        },
        () => {
          trace.acted = true;
        },
      );
      // Keys that arrive from here on wait behind the lease or follow the CR: they are older than the record of this
      // prompt, or can be, and stand in the box all the same.
      const keysBefore = session.lastHumanInputAt();
      const keptKeys = (): boolean => {
        if (session.lastHumanInputAt() === keysBefore) return false;
        unsentSince.set(name, clock.now() + RECORD_LAG_MS);
        return true;
      };
      try {
        await submitPrompt({
          target,
          text,
          profile,
          clock,
          registryStatus: () => registryStatus(name),
          turnStarted: () => watcher.turnStarted(name, turn),
        });
      } catch (error) {
        if (error instanceof ControlError && error.code === 'prompt_stalled') {
          // The text reached the terminal: it stays counted, and it may still stand in the input box.
          reservation.commit();
          if (!keptKeys()) unsentSince.set(name, turn.submittedAt);
          // The CR was sent: `result` may find the turn after all.
          if (error.details?.[0]?.issue === 'no_turn') watcher.noteSubmitted(name, turn);
          notify();
          throw error;
        }
        reservation.release();
        if (stop.reason instanceof Error) throw stop.reason;
        if (error instanceof TerminalError && error.code === 'SESSION_ENDED') {
          throw new ControlError('terminal_not_found');
        }
        throw error;
      }
      reservation.commit();
      // Its CR emptied the box; keys that arrived meanwhile are marked later than this.
      sentAt.set(name, turn.submittedAt);
      if (!keptKeys()) unsentSince.delete(name);
      watcher.noteSubmitted(name, turn);
      notify();
      return { token: turn.token, submittedAt: toIsoTime(turn.submittedAt) };
    } finally {
      typing.delete(name);
    }
  }

  /**
   * The first prompt of a session that `spawn` started, with its own audit line. The session lives and counts whatever
   * becomes of the prompt, so its name must reach the caller: a refusal that typed nothing answers null, and a stalled
   * prompt, which may have been delivered, stays an error that names the session.
   */
  async function firstPrompt(
    principal: GrantPrincipal,
    name: string,
    prompt: string,
  ): Promise<ControlSpawnResponse['prompt']> {
    try {
      return await audited(principal, 'prompt', name, (trace) => typePrompt(principal.grantId, name, prompt, trace));
    } catch (error) {
      if (error instanceof ControlError && error.code === 'prompt_stalled') {
        throw new ControlError(error.code, [...(error.details ?? []), { path: 'session', issue: name }]);
      }
      if (error instanceof ControlError || error instanceof TerminalError) return null;
      throw error;
    }
  }

  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      timers.setTimeout(resolve, ms);
    });

  const probe = async (name: string): ReturnType<RegistryStatusProbe> => {
    try {
      return await registryStatus(name);
    } catch {
      return null;
    }
  };

  // ---- the operations of a grant ------------------------------------------------------------------------------------------

  function agent(principal: GrantPrincipal): ControlAgent {
    const id = principal.grantId;

    const ownGrant = (): GrantView => {
      try {
        return grants.view(id);
      } catch {
        throw new ControlError('grant_required');
      }
    };

    return {
      whoami: () =>
        audited(principal, 'whoami', null, async () => {
          mode.assertOn();
          await refreshLaunch();
          const { label, kind, subject, verbs, budgets, used, expiresAt, idleExpiresAt } = ownGrant();
          return {
            mode: mode.state().mode,
            grant: { id, label, kind, subject, verbs, budgets, used, expiresAt, idleExpiresAt },
            launchUnprompted,
            promptsEnabled: profile.verifiedAt !== null,
          };
        }),

      ls: () =>
        audited(principal, 'ls', null, () => {
          guard(id, 'observe');
          const sessions = grants
            .controlled()
            .filter((row) => row.grantId === id)
            .flatMap((row): ControlSessionView[] => {
              const info = terminals.get(row.name)?.info();
              if (info === undefined) return [];
              const turn = watcher.lastTurn(row.name);
              return [
                {
                  name: row.name,
                  role: row.role,
                  folder: folderLabel(info.cwd),
                  startedAt: toIsoTime(info.startedAt),
                  state: watcher.evaluate(row.name).brief,
                  note: notes.textOf(row.name),
                  lastPrompt: turn === null ? null : { token: turn.token, at: toIsoTime(turn.submittedAt) },
                },
              ];
            });
          return Promise.resolve({ sessions: sessions.slice(0, MAX_LISTED) });
        }),

      spawn: (body) =>
        audited(principal, 'spawn', null, async (trace) => {
          const { prompt } = body;
          guard(id, 'spawn');
          if (prompt !== undefined) guard(id, 'prompt');
          assertRunning();
          // Taken at once, so that two calls cannot both pass a budget; given back unless a session was started.
          const reservation = grants.reserveSpawn(id, {
            liveTerminals: terminals.liveCount(),
            maxSessions: config.maxSessions,
          });
          let name: string;
          let folder: string;
          try {
            const { folders, used, budgets, allowUnpromptedChildren } = grants.view(id);
            folder = await resolveSpawnFolder({
              requested: body.folder,
              roots: folders.map((root) => root.path),
              platform,
              realpath: deps.realpath,
            });
            await assertLaunch(id, folder);
            const holdSettings = !allowUnpromptedChildren;
            if (holdSettings) await assertHoldable(folder);
            if (prompt !== undefined) {
              requireProfile();
              // As it would be pasted; the session says later whether it can be.
              encode(prompt, 'on');
              if (used.prompts >= budgets.maxPrompts) throw budgetError('prompts');
            }
            guard(id, 'spawn');
            assertRunning();
            ({ name } = await terminals.create(folder, { holdSettings }).catch((error: unknown) => {
              // A start can fail after its process was spawned: then the call did something.
              trace.acted = error instanceof TerminalError && error.spawned;
              throw error;
            }));
            trace.session = name;
            trace.acted = true;
            if (!reservation.commit(name)) {
              // The grant ended while the process started: the session is nobody's, and it stays.
              mode.assertOn();
              throw new ControlError('grant_required');
            }
          } finally {
            reservation.release();
          }
          lineage.record(name, { grantId: id, label: principal.label });
          notify();
          const waited = await underGrant(id, new AbortController().signal, (signal) =>
            watcher.waitFor({ name, timeoutMs: SPAWN_READY_MS }, signal),
          );
          const startedReady = waited.outcome === 'ready';
          const typed = startedReady && prompt !== undefined ? await firstPrompt(principal, name, prompt) : null;
          return {
            name,
            folder: folderLabel(folder),
            state: watcher.evaluate(name).brief,
            startedReady,
            prompt: typed,
          };
        }),

      prompt: (name, body) =>
        audited(principal, 'prompt', name, async (trace) => {
          guard(id, 'prompt', name);
          assertRunning();
          requireProfile();
          const { key, text } = body;
          if (key !== undefined) {
            const kept = grants.recallPrompt(id, name, key);
            if (isKept(kept)) {
              if ('stalled' in kept) throw kept.stalled;
              return { ...kept.answer, duplicate: true };
            }
          }
          const remember = (kept: Kept): void => {
            if (key !== undefined) grants.rememberPrompt(id, name, key, kept);
          };
          try {
            const typed = await typePrompt(id, name, text, trace);
            const answer = { ...typed, state: watcher.evaluate(name).brief, duplicate: false };
            remember({ answer });
            return answer;
          } catch (error) {
            if (error instanceof ControlError && error.code === 'prompt_stalled') remember({ stalled: error });
            throw error;
          }
        }),

      wait: (name, query, signal) =>
        audited(principal, 'wait', name, async () => {
          guard(id, 'observe', name);
          if (draining) throw new ControlError('control_disabled');
          const reservation = grants.reserveWait(id);
          const { after, until, timeoutMs } = query;
          try {
            return await underGrant(id, signal, (inner) =>
              watcher.waitFor(
                {
                  name,
                  timeoutMs,
                  ...(after === undefined ? {} : { after }),
                  ...(until === undefined ? {} : { until }),
                },
                inner,
              ),
            );
          } finally {
            reservation.release();
          }
        }),

      result: (name, query, signal) =>
        audited(principal, 'result', name, () => {
          guard(id, 'observe', name);
          sessionOf(name);
          const last = query.turn === 'last';
          const turn = last ? watcher.lastTurn(name) : watcher.turn(name, query.turn);
          if (!last && turn === null) {
            throw new ControlError('not_observable', [{ path: 'turn', issue: 'unknown_turn' }]);
          }
          const sessionId = linker.link(name)?.sessionId ?? null;
          if (sessionId === null) throw new ControlError('not_observable');
          return underGrant(id, signal, async (inner) => {
            const answer = await readResult({
              monitor,
              sessionId,
              turn,
              turnEnded: () => {
                const status = linker.link(name)?.registryStatus;
                return status !== 'busy' && status !== 'waiting';
              },
              fingerprint: (text) => audit.fingerprint(text),
              clock,
              timers,
              signal: inner,
            });
            // A person may have taken the session back while the transcript was read: what it holds now is theirs.
            if (grants.roleOf(id, name) === 'taken_over') throw new ControlError('taken_over');
            return answer;
          });
        }),

      interrupt: (name) =>
        audited(principal, 'interrupt', name, async (trace) => {
          guard(id, 'interrupt', name);
          assertRunning();
          const session = sessionOf(name);
          const idle = { name, sent: false, reason: 'idle' as const };
          const { readiness } = watcher.evaluate(name).readiness;
          if (readiness === 'ready') return idle;
          // Never at a dialog, where ESC answers it, and never where the state is not observed.
          if (readiness !== 'busy') throw notReady(readiness);
          if (humanIsActive(session.lastHumanInputAt(), clock.now())) throw new ControlError('human_active');
          const previous = escAt.get(name);
          if (previous !== undefined && clock.now() - previous < INTERRUPT_SPACING_MS) {
            throw new ControlError('session_busy');
          }
          const lease = session.beginControlWrite();
          if (lease === null) throw new ControlError('session_busy');
          try {
            // Read under the lease: from here the keys of a person wait.
            const status = await probe(name);
            assertRunning();
            guard(id, 'interrupt', name);
            if (status === 'idle') return idle;
            if (status !== 'busy') throw notReady(status === 'waiting' ? 'blocked' : 'not_observable');
            if (!lease.write(ESC)) throw new ControlError('session_busy');
            trace.acted = true;
            escAt.set(name, clock.now());
          } finally {
            lease.end();
          }
          for (let waited = 0; ; waited += STALL_POLL_MS) {
            if ((await probe(name)) === 'idle' || watcher.evaluate(name).readiness.readiness === 'ready') break;
            if (waited >= STALL_TIMEOUT_MS) throw new ControlError('interrupt_stalled');
            await pause(STALL_POLL_MS);
          }
          return { name, sent: true, reason: 'sent' as const };
        }),

      kill: (name) =>
        audited(principal, 'kill', name, async () => {
          guard(id, 'kill', name);
          if (!(await terminals.kill(name))) throw new ControlError('terminal_not_found');
          notify();
          return { name };
        }),

      note: (name, body) =>
        audited(principal, 'note', name, () => {
          guard(id, 'note', name);
          sessionOf(name);
          const kept = notes.set({
            name,
            text: body.text,
            ttlSeconds: body.ttlSeconds,
            grantId: id,
            grantExpiresAt: Date.parse(ownGrant().expiresAt),
          });
          notify();
          return Promise.resolve({ name, expiresAt: toIsoTime(kept.expiresAt) });
        }),
    };
  }

  // ---- the operations of a person -----------------------------------------------------------------------------------------

  const view = (): ControlView => buildControlView({ clock, mode, grants, notes, audit, launchUnprompted });

  async function createScriptGrant(input: ControlCreateGrantBody): Promise<{ grant: GrantView; bearer: string }> {
    mode.assertOn();
    const folders: { key: string; path: string }[] = [];
    for (const key of new Set(input.folders)) {
      const listed = await deps.folders.find(key);
      // Stored in its real spelling: a root that is replaced by a link later leads nowhere.
      const real = listed === null ? null : await realFolder(listed, { platform, realpath: deps.realpath });
      if (real === null) throw new ControlError('grant_not_found', [{ path: 'folders', issue: 'unknown' }]);
      folders.push({ key, path: real });
    }
    // A name that no terminal has yet could become one that the person never saw.
    if (input.named.some((name) => terminals.get(name) === undefined)) {
      throw new ControlError('grant_not_found', [{ path: 'named', issue: 'not_live' }]);
    }
    await refreshLaunch();
    const cwds = input.named.flatMap((name) => terminals.get(name)?.info().cwd ?? []);
    const seen = new Map((await Promise.all([...folders.map((folder) => folder.path), ...cwds].map(marksOf))).flat());
    const created = grants.create({ ...input, folders });
    seenSettings.set(created.grant.id, seen);
    // Power is given only once its line is written; a failed append has paused control and revoked the grant.
    const written = await audit.record({ verb: 'grant_create', outcome: 'ok', grant: created.grant });
    if (!written || !grants.list().some((grant) => grant.id === created.grant.id)) {
      throw new ControlError('control_disabled');
    }
    logger.info('control.grant', { phase: 'created' });
    notify();
    return created;
  }

  function sweep(): void {
    mode.sweep();
    grants.sweep();
    void audit.sweep();
  }

  function armSweeper(): void {
    sweeper = timers.setTimeout(() => {
      sweep();
      armSweeper();
    }, SWEEP_MS);
  }

  function beginDrain(): void {
    draining = true;
    endWaits(() => true);
    watcher.cancelAll(new ControlError('control_disabled'));
  }

  return {
    view,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async setMode(target) {
      await mode.setMode(target);
      await refreshLaunch();
      return view();
    },
    pause() {
      mode.pause('human');
      return view();
    },
    async resume() {
      await mode.resume();
      return view();
    },
    createScriptGrant,
    revoke(id) {
      const { label } = grants.view(id);
      grants.revoke(id);
      record({ verb: 'grant_revoke', outcome: 'ok', grant: { id, label } });
      return { id };
    },
    takeOver(name) {
      sessionOf(name);
      const by = lineage.startedBy(name);
      const count = grants.takeOver(name);
      notes.removeBySession(name);
      record({
        verb: 'take_over',
        outcome: 'ok',
        session: name,
        grant: by === null ? null : { id: by.grantId, label: by.label },
      });
      notify();
      return { name, grants: count };
    },
    audit: (limit) => audit.tail(limit),

    verify: (header) => grants.verify(header),
    mode: () => mode.state().mode,
    agent,

    status: () => ({ mode: mode.state().mode, grants: grants.list().length }),
    startedBy: (name) => lineage.startedBy(name),
    accessCodeMinted() {
      void audit.accessCodeMinted();
      notify();
    },
    beginDrain,
    async start() {
      await refreshLaunch();
      if (!stopped && sweeper === null) armSweeper();
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      if (sweeper !== null) timers.clearTimeout(sweeper);
      sweeper = null;
      beginDrain();
      grants.revokeAll('shutdown');
      watcher.dispose();
      notes.clear();
      offTerminals();
      await audit.flush();
    },
  };
}
