// The restore list of the Workspace (ADR 0113): what the sidebar draws of it and what a person does with it. A restore is the
// resume route the dialogs use, one session after another; the server decides the folder and the arguments. The provider is
// mounted by the page, so folding the list keeps a run going, and leaving the page ends it after the call in flight. Without a
// provider `useRestore()` is inert.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { describeApiError } from '../../data/api-errors.ts';
import { useAuthSession } from '../../data/hooks/useAuth.ts';
import { LINKED_SESSIONS_LIMIT, useFolders, useLinkedSessions } from '../../data/hooks/useFolders.ts';
import { useForgetRestorable, useRestorable } from '../../data/hooks/useRestorable.ts';
import { useResumeTerminalSession } from '../../data/hooks/useTerminalActions.ts';
import { useTerminalState } from '../../data/hooks/useTerminalState.ts';
import { useT } from '../../i18n/context.ts';
import { attentionPrefsOf } from '../../lib/prefs.ts';
import { runRestore, type RestoreOutcome } from '../../lib/restore-run.ts';
import {
  buildRestoreView,
  canRestoreAll,
  ghostRowsOf,
  NO_RESTORE,
  NO_RUN,
  type GhostRow,
  type RestoreView,
  type RestoreViewInput,
  type RunState,
} from '../../lib/restore-view.ts';
import { buildWorkspaceView, type LiveSession } from '../../lib/workspace-view.ts';
import { useAnnounce } from '../../state/announcer.tsx';
import { usePrefs } from '../../state/prefs-store.ts';
import { useShowToast } from '../../state/toast-store.ts';
import type { GhostActions } from './GhostRows.tsx';
import type { BannerActions } from './RestoreBanner.tsx';

export interface Restore extends GhostActions, BannerActions {
  view: RestoreView;
}

const nothing = (): void => undefined;
const INERT: Restore = {
  view: NO_RESTORE,
  restoreAll: nothing,
  restoreOne: nothing,
  retryFailed: nothing,
  stopRun: nothing,
  forget: nothing,
  dismissBanner: nothing,
  resumeCopy: nothing,
};

const RestoreContext = createContext<Restore>(INERT);

export function useRestore(): Restore {
  return useContext(RestoreContext);
}

const NO_SESSIONS: readonly LiveSession[] = [];

/** The pause between two resumes; an abort ends it at once. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

function without<T>(set: ReadonlySet<T>, values: readonly T[]): Set<T> {
  const next = new Set(set);
  for (const value of values) next.delete(value);
  return next;
}

export interface RestoreProviderProps {
  /** The name of the selected terminal, '' for none. */
  selected: string;
  /** Selects a restored terminal; `focus`: the person asked for this one, so the terminal takes the focus. */
  onSelect: (session: LiveSession, options: { focus: boolean }) => void;
  /** Opens the resume dialog for a session, which offers a copy of it. */
  onResumeCopy: (sessionId: string) => void;
  children: ReactNode;
}

export function RestoreProvider({ selected, onSelect, onResumeCopy, children }: RestoreProviderProps) {
  const t = useT();
  const announce = useAnnounce();
  const showToast = useShowToast();
  const { prefs, setPref } = usePrefs();
  const authenticated = useAuthSession().data?.authenticated === true;
  const list = useRestorable();
  const response = authenticated ? list.data : undefined;
  const folders = useFolders();
  const terminal = useTerminalState({ eventsOpen: true });
  const live = terminal.data?.sessions ?? NO_SESSIONS;
  const { mutateAsync: resume } = useResumeTerminalSession();
  const { mutate: forgetRows } = useForgetRestorable();
  const linked = useLinkedSessions(
    (response?.entries ?? []).slice(0, LINKED_SESSIONS_LIMIT).map((entry) => entry.sessionId),
  );

  const [run, setRun] = useState<RunState>(NO_RUN);
  const [failures, setFailures] = useState<ReadonlyMap<string, Error>>(new Map());
  // a restored row is hidden while the list is the answer that still held it
  const [restored, setRestored] = useState<ReadonlyMap<string, number>>(new Map());

  const monitor = useMemo(
    () => new Map((linked.data?.items ?? []).map((summary) => [summary.id, summary])),
    [linked.data],
  );
  const folderKeys = useMemo(() => {
    const known = folders.data?.folders;
    if (known === undefined && !folders.isError) return null;
    const input = { folders: known ?? [], sessions: live, monitor: new Map(), filter: '', open: {}, selected: '' };
    return buildWorkspaceView(input).rows.map((row) => row.folder.key);
  }, [folders.data, folders.isError, live]);

  const input: RestoreViewInput = {
    response,
    folders: folderKeys,
    live,
    monitor,
    titles: attentionPrefsOf(prefs).workspaceTitles,
    hidden: new Set([...restored].filter(([, at]) => at === list.dataUpdatedAt).map(([id]) => id)),
    failures,
    run,
    dismissedRunId: prefs.restoreDismissed ?? '',
  };
  const view = buildRestoreView(input);

  // what a run reads long after the render that started it
  const latest = useRef({ input, selected, onSelect });
  useLayoutEffect(() => {
    latest.current = { input, selected, onSelect };
  });
  const answeredAt = useRef(0);
  useLayoutEffect(() => {
    answeredAt.current = list.dataUpdatedAt;
  }, [list.dataUpdatedAt]);

  const [controllers] = useState(() => new Set<AbortController>());
  const running = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      for (const controller of controllers) controller.abort();
      controllers.clear();
    },
    [controllers],
  );

  /** Resumes these rows one after another; `all` is a run of the banner, else the single row a person pressed. */
  async function start(rows: readonly GhostRow[], all: boolean): Promise<void> {
    if (rows.length === 0 || (all && running.current !== null)) return;
    const controller = new AbortController();
    controllers.add(controller);
    if (all) running.current = controller;
    const ids = rows.map((row) => row.entry.id);
    setRun((before) => ({
      ...before,
      queued: new Set([...before.queued, ...ids]),
      ...(all ? { progress: { done: 0, total: ids.length }, finished: null } : {}),
    }));
    const failed: string[] = [];
    let count = 0;

    const onStep = (id: string, outcome: RestoreOutcome | null): void => {
      if (outcome === null) {
        setFailures((before) => new Map([...before].filter(([key]) => key !== id)));
        setRun((before) => ({
          ...before,
          queued: without(before.queued, [id]),
          starting: new Set([...before.starting, id]),
        }));
        return;
      }
      if (outcome.kind === 'failed') {
        failed.push(id);
        setFailures((before) => new Map([...before, [id, outcome.error]]));
      }
      if (outcome.kind === 'restored') {
        count += 1;
        setRestored((before) => new Map([...before, [id, answeredAt.current]]));
        // the first of a run is selected only where nothing is; a page that was left selects nothing
        const wanted = !all || (count === 1 && latest.current.selected === '');
        if (wanted && controllers.has(controller)) latest.current.onSelect(outcome.session, { focus: !all });
      }
      setRun((before) => ({
        ...before,
        queued: without(before.queued, [id]),
        starting: without(before.starting, [id]),
        progress:
          all && before.progress !== null ? { ...before.progress, done: before.progress.done + 1 } : before.progress,
      }));
    };

    const stoppedBy = await runRestore(
      rows.map((row) => row.entry),
      {
        resume: (sessionId) => resume({ sessionId, fork: false }),
        liveSessionIds: () => new Set(latest.current.input.live.flatMap((session) => session.link.sessionId ?? [])),
        sleep: pause,
        spacingMs: latest.current.input.response?.spacingMs ?? 0,
        signal: controller.signal,
      },
      onStep,
    );
    // gone from the set: the page was left
    if (!controllers.delete(controller)) return;
    if (all) running.current = null;
    setRun((before) => ({
      ...before,
      queued: without(before.queued, ids),
      ...(all
        ? {
            progress: null,
            finished: failed.length === 0 ? null : { failed, limit: stoppedBy === 'terminal_limit' },
          }
        : {}),
    }));
    if (all && !controller.signal.aborted && failed.length === 0 && count > 0) {
      announce(t('workspace.restore.done', { count }), { force: true });
    }
  }

  const rowsNow = (): GhostRow[] => ghostRowsOf(latest.current.input);
  const value: Restore = {
    view,
    restoreAll: () => {
      void start(rowsNow().filter(canRestoreAll), true);
    },
    restoreOne: (id) => {
      void start(
        rowsNow().filter((row) => row.entry.id === id && row.state.kind !== 'starting'),
        false,
      );
    },
    retryFailed: () => {
      const failed = view.banner?.kind === 'finished' ? view.banner.failed : [];
      // the server says again why when one cannot come back any more; one that is on its way already gets no second resume
      void start(
        rowsNow().filter(
          (row) => failed.includes(row.entry.id) && row.state.kind !== 'starting' && row.state.kind !== 'queued',
        ),
        true,
      );
    },
    stopRun: () => {
      running.current?.abort();
    },
    forget: (ids) => {
      setFailures((before) => new Map([...before].filter(([key]) => !ids.includes(key))));
      forgetRows(
        { ids },
        {
          onError: (error) => {
            showToast(describeApiError(error, t) ?? '', { kind: 'error' });
          },
        },
      );
    },
    dismissBanner: () => {
      const id = response?.lastRun?.id;
      if (id !== undefined) setPref('restoreDismissed', id);
      setRun((before) => ({ ...before, finished: null }));
    },
    resumeCopy: onResumeCopy,
  };

  return <RestoreContext value={value}>{children}</RestoreContext>;
}
