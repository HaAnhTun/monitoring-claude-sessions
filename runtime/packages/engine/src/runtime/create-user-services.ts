// The real user services (CAW-31, design 06 1.7, design 02 sections 8 and 9, design 03 7.3, ADR 0084, 0091, 0093, 0094): what a user
// instance has that a task instance does not. `createInstanceRuntime` calls this factory only when `ctx.kind` is `user`; the result is
// `InstanceRuntime.user`, which the server reads for the census (stop guard, control op `terminals`), the access service (control op
// `access`, the cookie, the Bearer token of the reader routes), the terminal host (routes, socket, event feed), the folder service and
// the store of the layout (the layout routes).
//
// It joins the pieces that no single area owns:
//   - the terminal service (`createDefaultTerminalService`: the addon backend, the orphan registry under `ctx.mcsHome`);
//   - the folder service of the sidebar, and the linker that tells which monitored session a terminal is (its registry snapshot is
//     shared, the importer hint is `ingest.hintSession`, the process table is `listDescendantPids`);
//   - the folder picker (the Windows dialog; the fake one of the testkit under the test hook);
//   - the terminal host over them, and the access service (the control token is read from `run/control.token`, which boot writes
//     after the runtime was created, so it is read at each check);
//   - the restore list (ADR 0113, `data/terminal-restore.json`), unless `terminal.restore` is `off` or there is no terminal
//     backend. It opens its run after the sweep, then hears the terminals and the linker; a stop freezes it before anything is ended;
//   - the plane of agent control (ADR 0116), where a terminal can run: over the host (a session it starts is linked), the linker,
//     the query layer, the folder list and a read of the registry of its own. It is off at the start; a drain of the census drains
//     it too, and every access code that is made is a line of its audit, also while it is off;
//   - the store of the layout (ADR 0121, `<instanceDir>/customize/`), over the panel types of the generated catalogue
//     `BUILTIN_PANELS` (ADR 0124). It is given nothing of the terminals: a layout never touches a process. A store that
//     cannot read its folder serves the built-in layout, and its start never fails the start of the app;
//   - the writer of the home documents (ADR 0128, `customize/AGENTS.md` and `CLAUDE.md`): it runs before the store starts
//     and then on every tick of the store, so a file that is missing, stale or edited is written again.
// The components start in this order and stop in the reverse order: `folders`, `terminal-link`, `customize`, `terminal`, and
// `control` where there is a plane. The terminal one
// sweeps the registry of a dead run first (at most 10 s; a failing or slow sweep never keeps the app down), registers the
// synchronous kill of every process at `process.on('exit')`, and at stop kills every session (`shutdown`), then takes the hook off
// when no process is left (CAW-156: an exit during the shutdown, or after a session that could not be ended, still kills) and
// closes the host. The fake-terminals test hook is NOT applied here: the server wraps the census of `runtime.user` once.
// Nothing here logs a name, a path, a code or a token: events carry a count or a code word at most.
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { BUILTIN_PANELS, catalogueFromDefinitions } from '@mcs/shared/layout';

import type { CustomizeFs } from '../customize/fs.ts';
import { createHomeDocsWriter } from '../customize/home.ts';
import { openCustomizeStore } from '../customize/store.ts';
import type { Stmt } from '../db/driver.ts';
import { onCommitted } from '../db/write.ts';
import { createRegistrySnapshot, type RegistrySnapshot } from '../external/registry.ts';
import { createFolderService, type FolderServiceDeps } from '../folders/service.ts';
import { createTerminalLinker } from '../link/linker.ts';
import type { ProcessTreePort } from '../link/types.ts';
import { hostPlatform } from '../platform/host.ts';
import { listDescendantPids, pidAlive } from '../platform/process.ts';
import { createDefaultTerminalService, type DefaultTerminalOptions } from '../terminal/default.ts';
import { createFolderPicker, type FolderPickerPort } from '../terminal/folder-picker.ts';
import { createTerminalHost } from '../terminal/host.ts';
import type { TerminalService } from '../terminal/manager.ts';
import { createRealNativeTerminal, type NativeTerminal } from '../terminal/native-terminal.ts';
import { createRestoreRecorder } from '../terminal/restore-recorder.ts';
import { createRestoreService, type RestoreService } from '../terminal/restore-service.ts';
import { createRestoreStore, restoreFileOf } from '../terminal/restore-store.ts';
import { createControlPlane, type ControlPlane } from '../terminal-control/control-service.ts';
import { createFolderPort } from '../terminal-control/folder-scope.ts';
import { createMonitorAdapter, createRegistryStatusProbe } from '../terminal-control/monitor-adapter.ts';
import { assertNotLink } from '../workspace/fsio.ts';
import { resolveWorkspace } from '../workspace/paths.ts';
import { createAccessService, type AccessService } from './access-service.ts';
import type { InstanceContext } from './context.ts';
import type { IngestService, RuntimeComponent } from './instance-runtime.ts';
import type { UserServices } from './user-services.ts';

/** How long the start waits for the sweep of the registry of a dead run (design 01 section 5). */
export const SWEEP_BUDGET_MS = 10_000;

/** A control token file is 64 hex digits and a line feed; a larger file is not one. */
const TOKEN_FILE_MAX_BYTES = 4096;
const CONTROL_TOKEN_RE = /^[0-9a-f]{64}$/;

/** The part of `process` the exit hook needs; a test passes a script. */
export interface ExitHook {
  on(event: 'exit', listener: () => void): unknown;
  off(event: 'exit', listener: () => void): unknown;
}

/** What a test replaces; production passes nothing. */
export interface CreateUserServicesOptions {
  /** Replaces the whole terminal service (a script). Default: `createDefaultTerminalService` with `terminal` below. */
  readonly terminalService?: TerminalService;
  /** Options of the default terminal service: a scripted backend, the environment of the children, the platform. */
  readonly terminal?: Pick<
    DefaultTerminalOptions,
    'backend' | 'platform' | 'arch' | 'release' | 'env' | 'home' | 'load' | 'mcsHome'
  >;
  /** The folder dialog; `null` for none. Default: `createFolderPicker` (the Windows dialog, or the fake one under the test hook). */
  readonly picker?: FolderPickerPort | null;
  /**
   * The launcher of a window of the person's own terminal (CAW-145); `null` for none. Default: the real one for the platform of the
   * terminal options, over the environment of `terminal.env`.
   */
  readonly native?: NativeTerminal | null;
  /** The environment the picker reads its test hook from. Default: `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Replaces pieces of the folder service (the DA memory, the file system). */
  readonly folders?: FolderServiceDeps;
  /** Replaces single members of the file access of the layout store. */
  readonly customizeFs?: Partial<CustomizeFs>;
  /** The registry of the Claude home, shared by the linker and the folder service. Default: a snapshot over `ctx.claudeHome`. */
  readonly registry?: Pick<RegistrySnapshot, 'read'>;
  /** The process table of the linker. Default: `listDescendantPids`. */
  readonly tree?: ProcessTreePort;
  /** Whether a pid is alive (the registry and the linker). Default: the real probe. */
  readonly pidAlive?: (pid: number) => boolean;
  /** The control token for the Bearer check; `null` while there is none. Default: `run/control.token` of the instance. */
  readonly controlToken?: () => string | null;
  /** How long the start waits for the sweep. Default `SWEEP_BUDGET_MS`. */
  readonly sweepBudgetMs?: number;
  /** Default: `process`. */
  readonly exitHook?: ExitHook;
}

/**
 * The control token of the instance as a function that reads it at each call: boot writes `run/control.token` after the runtime
 * (and so this factory) was created, and a new boot replaces it. A link, a missing, unreadable or oversized file and any content
 * that is not 64 lower-case hex digits are `null`. Synchronous (the access service asks it synchronously) and cheap: one small file.
 */
function controlTokenOf(file: string): () => string | null {
  return () => {
    try {
      assertNotLink(file);
      if (statSync(file).size > TOKEN_FILE_MAX_BYTES) return null;
      const text = readFileSync(file, 'utf8').trim();
      return CONTROL_TOKEN_RE.test(text) ? text : null;
    } catch {
      return null;
    }
  };
}

/** The importer hint and the database fallback of the linker, over the query layer of the context. */
function sessionQueries(ctx: InstanceContext): {
  sessionKnown: (sessionUid: string) => boolean;
  sessionsSince: (projectKey: string, sinceMs: number) => readonly string[];
} {
  // prepared at the first use: only the fallback after the fast window asks, and most terminals link long before
  let since: Stmt<{ uid: string }> | null = null;
  return {
    sessionKnown: (sessionUid) => ctx.queries.resumeFacts(ctx.scope, sessionUid) !== null,
    sessionsSince: (projectKey, sinceMs) => {
      since ??= ctx.db.driver.prepare<{ uid: string }>(
        `SELECT s.session_uid AS uid FROM sessions s JOIN projects p ON p.id = s.project_id
          WHERE p.project_key = :key AND s.first_seen_at >= :since
          ORDER BY s.first_seen_at, s.session_uid LIMIT 50`,
      );
      return since.all({ key: projectKey, since: sinceMs }).map((row) => row.uid);
    },
  };
}

export function createUserServices(
  ctx: InstanceContext,
  // the part of the runtime's services that the linker needs: the importer hint (a `RuntimeServices` is assignable to it)
  services: { readonly ingest: Pick<IngestService, 'hintSession'> },
  options: CreateUserServicesOptions = {},
): UserServices {
  const alive = options.pidAlive ?? pidAlive;
  const exitHook: ExitHook = options.exitHook ?? process;
  const sweepBudgetMs = options.sweepBudgetMs ?? SWEEP_BUDGET_MS;

  const terminal: TerminalService =
    options.terminalService ??
    createDefaultTerminalService({
      config: ctx.config.runtime.terminal,
      logger: ctx.logger,
      clock: ctx.clock,
      // the orphan registry lives under the home the instance was built with, which a test sets without touching `process.env`
      mcsHome: ctx.mcsHome,
      ...options.terminal,
    });

  const registry =
    options.registry ??
    createRegistrySnapshot({ claudeHome: ctx.claudeHome, pidAlive: alive, now: () => ctx.clock.now() });
  const tree: ProcessTreePort = options.tree ?? {
    descendants: async (rootPid) => {
      const found = await listDescendantPids(rootPid);
      return found === null ? null : new Set(found);
    },
  };
  const linker = createTerminalLinker({
    registry,
    tree,
    clock: ctx.clock,
    config: ctx.config.runtime.projects,
    ...sessionQueries(ctx),
    hintSession: (sessionUid) => {
      services.ingest.hintSession(sessionUid);
    },
    pidAlive: alive,
    logger: ctx.logger,
  });
  const folders = createFolderService(ctx, { linker, registry, ...options.folders });
  const picker =
    options.picker !== undefined
      ? options.picker
      : createFolderPicker(options.env === undefined ? {} : { env: options.env });
  const native =
    options.native !== undefined
      ? options.native
      : createRealNativeTerminal({
          config: ctx.config.runtime.terminal,
          logger: ctx.logger,
          clock: ctx.clock,
          platform: options.terminal?.platform ?? hostPlatform,
          ...(options.terminal?.env === undefined ? {} : { env: options.terminal.env }),
        });

  /** The restore list, or none: with the policy `off` or without a backend its file is left as it is. */
  function restoreList(): RestoreService | null {
    const { restore: policy, restoreSpacingMs, maxSessions } = ctx.config.runtime.terminal;
    if (policy === 'off' || !terminal.status().supported) return null;
    const store = createRestoreStore({ file: restoreFileOf(ctx.instanceDir), now: () => ctx.clock.now() });
    return createRestoreService({
      store,
      recorder: createRestoreRecorder({ store, clock: ctx.clock, logger: ctx.logger }),
      clock: ctx.clock,
      logger: ctx.logger,
      policy,
      spacingMs: restoreSpacingMs,
      maxSessions,
      folders,
      linker,
      hintSession: (sessionUid) => {
        services.ingest.hintSession(sessionUid);
      },
      liveCount: () => terminal.liveCount(),
      bootedAtMs: ctx.clock.now(),
    });
  }
  const restore = restoreList();
  /** The ways out of the listeners of the restore list. */
  const unheard: (() => void)[] = [];
  const host = createTerminalHost({ service: terminal, folders, linker, picker, native, clock: ctx.clock, restore });

  /** The plane of agent control, or none where no terminal can run. */
  function controlPlane(): ControlPlane | null {
    if (!terminal.status().supported) return null;
    const { maxSessions, args } = ctx.config.runtime.terminal;
    // no memo: whether something may be typed is decided on what the registry says now
    const fresh =
      options.registry ??
      createRegistrySnapshot({
        claudeHome: ctx.claudeHome,
        pidAlive: alive,
        now: () => ctx.clock.now(),
        memoMs: 0,
      });
    return createControlPlane({
      clock: ctx.clock,
      logger: ctx.logger,
      instanceDir: ctx.instanceDir,
      claudeHome: ctx.claudeHome,
      terminals: {
        create: (folder, options) => host.sessions.create({ path: folder, ...options }),
        get: (name) => terminal.get(name),
        liveCount: () => terminal.liveCount(),
        kill: (name) => terminal.kill(name),
        onChange: (listener) => terminal.onChange(listener),
      },
      config: { maxSessions, args },
      linker,
      monitor: createMonitorAdapter({
        queries: ctx.queries,
        scope: ctx.scope,
        onCommit: (listener) => onCommitted(ctx.db, listener),
      }),
      folders: createFolderPort(folders),
      registryStatus: createRegistryStatusProbe({ linker, registry: fresh }),
    });
  }
  const control = controlPlane();

  const panelTypes = catalogueFromDefinitions(BUILTIN_PANELS);
  const customizeWs = resolveWorkspace(path.dirname(ctx.instanceDir), path.basename(ctx.instanceDir));
  const homeDocs = createHomeDocsWriter({
    ws: customizeWs,
    clock: ctx.clock,
    logger: ctx.logger,
    errors: ctx.errors,
    fs: options.customizeFs,
  });
  const customize = openCustomizeStore({
    ws: customizeWs,
    clock: ctx.clock,
    catalogue: () => panelTypes,
    logger: ctx.logger,
    errors: ctx.errors,
    fs: options.customizeFs,
    tickJobs: [() => homeDocs.ensure()],
  });

  /** A layout is never worth the app: a store that could not start serves the built-in layout. */
  async function startCustomize(): Promise<void> {
    // here as well as on the ticks: a store that cannot start never ticks
    await homeDocs.ensure();
    try {
      await customize.start();
    } catch {
      // a code word only: the text of an error may hold a path
      const code = 'customize_start_failed';
      ctx.logger.warn(code, { code });
      ctx.errors.push({ source: 'customize', code, where: null, message: code });
    }
  }

  const accessService = createAccessService({
    clock: ctx.clock,
    controlToken: options.controlToken ?? controlTokenOf(path.join(ctx.instanceDir, 'run', 'control.token')),
  });
  /** Every code that is made leaves a line in the control audit, whatever the switch says. */
  const access: AccessService =
    control === null
      ? accessService
      : {
          ...accessService,
          mint: () => {
            const minted = accessService.mint();
            control.accessCodeMinted();
            return minted;
          },
        };

  // ---- the exit hook and the sweep ---------------------------------------------------------------------------------------

  /** `process.on('exit')`: no await and no spawn is possible there, only a synchronous kill of every process that may still run. */
  const onExit = (): void => {
    terminal.emergencyKillSync();
  };

  /** Waits for the sweep at most the budget. A slow or failing sweep is a warning (a code word, never the text of an error). */
  async function sweepWithinBudget(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const budget = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => {
        resolve('late');
      }, sweepBudgetMs);
    });
    try {
      const swept = Promise.resolve()
        .then(() => terminal.sweepOrphans())
        .then(
          () => 'done' as const,
          () => 'failed' as const,
        );
      const outcome = await Promise.race([swept, budget]);
      if (outcome === 'late') ctx.logger.warn('terminal_sweep_budget', { durationMs: sweepBudgetMs });
      else if (outcome === 'failed') ctx.logger.warn('terminal_sweep_failed', { code: 'sweep_failed' });
    } finally {
      clearTimeout(timer);
    }
  }

  const components: readonly RuntimeComponent[] = [
    { name: 'folders', start: () => folders.start(), stop: () => folders.stop() },
    {
      name: 'terminal-link',
      start: () => {
        linker.start();
      },
      stop: () => linker.stop(),
    },
    { name: customize.name, start: startCustomize, stop: (deadlineMs) => customize.stop(deadlineMs) },
    {
      name: 'terminal',
      start: async () => {
        // registered first: a crash during the sweep must not leave a process behind either
        exitHook.on('exit', onExit);
        await sweepWithinBudget();
        if (restore === null) return;
        await restore.start();
        unheard.push(
          terminal.onChange((change) => {
            restore.onTerminalChange(change);
          }),
          linker.onChange((name, link) => {
            restore.onLinkChange(name, link);
          }),
        );
      },
      stop: async () => {
        try {
          // written before anything is killed; nothing to do when the drain of the stop did it (else the reason is `signal`)
          await restore?.freeze();
          // the sessions end here, so their links are forgotten and their viewers told before the host lets go
          await terminal.shutdown();
        } finally {
          await restore?.stop();
          for (const off of unheard.splice(0)) off();
          // The hook stays on while a process may still run (a lost session, a shutdown that gave up): the exit of this process
          // is the last try to end it here. The registry file that the shutdown keeps for it serves the sweep of a later start.
          if (terminal.liveCount() === 0) exitHook.off('exit', onExit);
          host.close();
        }
      },
    },
    ...(control === null ? [] : [{ name: 'control', start: () => control.start(), stop: () => control.stop() }]),
  ];

  const census: UserServices['census'] =
    control === null
      ? host.census
      : {
          count: () => host.census.count(),
          sessions: (limit) => host.census.sessions(limit),
          beginDrain: (info) => {
            // the terminals first: the list of the run is frozen and no session starts, whatever the plane does after
            host.census.beginDrain(info);
            control.beginDrain();
          },
        };

  return {
    census,
    access,
    accessService: access,
    terminal: host,
    folders,
    control,
    customize,
    components,
  };
}
