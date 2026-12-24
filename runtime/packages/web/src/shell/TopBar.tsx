import { lazy, Suspense, useContext, useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';

import { Button } from '../components/Button.tsx';
import { useAuthSession } from '../data/hooks/useAuth.ts';
import { useControlState } from '../data/hooks/useControlState.ts';
import { InstanceIdContext, useInstance } from '../data/hooks/useInstance.ts';
import { useHealth } from '../data/hooks/useHealth.ts';
import { useTerminalState } from '../data/hooks/useTerminalState.ts';
import { useFormat, useT } from '../i18n/context.ts';
import { chipOf } from '../lib/control-view.ts';
import { useStreamControls } from '../stream/StreamProvider.tsx';
import { useFreshness } from '../stream/useFreshness.ts';
import { useAnnounce } from '../state/announcer.tsx';
import { useShowToast } from '../state/toast-store.ts';
import { AgentControlChip } from './AgentControlChip.tsx';
import { LiveControl } from './LiveControl.tsx';
import { UserMenu } from './UserMenu.tsx';

const AgentControlDrawer = lazy(() =>
  import('./AgentControlDrawer.tsx').then((m) => ({ default: m.ConnectedAgentControlDrawer })),
);

/**
 * The shell polls `/health` at `poll.healthMs` whenever an instance is active, with or without a stream (UI-I4). It hands its
 * own `refetch` to the bar: the same query is also read from the cache by observers without a fetch function, and only an
 * observer that owns the fetch function can refetch it.
 */
function HealthPoll({ refetchRef }: { refetchRef: RefObject<(() => void) | null> }) {
  const { refetch } = useHealth();
  useEffect(() => {
    refetchRef.current = () => {
      void refetch();
    };
    return () => {
      refetchRef.current = null;
    };
  }, [refetch, refetchRef]);
  return null;
}

/**
 * Agent control in the header of a user instance (ADR 0116): the chip and, once opened, the drawer. It shows only to a browser
 * that holds the session, where a terminal can run. A change of the state is announced; a sign-in link made while the page
 * watches and the switch is not off is told in a toast, so that a person sees one they did not ask for.
 */
function AgentControl() {
  const t = useT();
  const format = useFormat();
  const announce = useAnnounce();
  const showToast = useShowToast();
  const [open, setOpen] = useState(false);
  const signedIn = useAuthSession().data?.authenticated === true;
  const { data: view } = useControlState();
  const terminals = useTerminalState({ eventsOpen: true });

  const state = view === undefined ? null : `${view.mode} ${String(view.grants.length)}`;
  const saidState = useRef<string | null>(null);
  const sayState = useEffectEvent((): void => {
    if (view === undefined) return;
    const chip = chipOf(view);
    announce(chip.key === 'control.chip.onGrants' ? t(chip.key, chip.args) : t(chip.key));
  });
  useEffect(() => {
    if (saidState.current !== null && state !== null && saidState.current !== state) sayState();
    saidState.current = state;
  }, [state]);

  const links = view?.accessCodes.count;
  const seenLinks = useRef<number | undefined>(undefined);
  const tellOfLink = useEffectEvent((): void => {
    const lastAt = view?.accessCodes.lastAt ?? null;
    if (view?.mode === 'off' || lastAt === null) return;
    showToast(t('control.signInLink', { time: format.clock(lastAt, { seconds: false }) }));
  });
  useEffect(() => {
    if (seenLinks.current !== undefined && links !== undefined && links > seenLinks.current) tellOfLink();
    seenLinks.current = links;
  }, [links]);

  if (!signedIn || view === undefined || terminals.data?.capabilities.available !== true) return null;
  return (
    <>
      <AgentControlChip
        view={view}
        onOpen={() => {
          setOpen(true);
        }}
      />
      {open ? (
        <Suspense fallback={null}>
          <AgentControlDrawer
            view={view}
            onClose={() => {
              setOpen(false);
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/**
 * The header of the shell, 48 px (ADR 0073 decision 4, review R-04): the instance title, the one Live control (the worse of the
 * connection and the ingestion, ADR 0033), "updated Ns ago" while the data is stale, the refresh button (it says "Retry now" while
 * the monitor cannot be reached) and the user menu; on a user instance the chip of agent control stands beside the Live
 * control. It only renders what `useFreshness` and the server's health say. The title is
 * a paragraph, not a heading: every page owns the one `h1` (6.6 rule 3). It also announces the transitions of the connection
 * politely through the shell's live region.
 */
export function TopBar() {
  const t = useT();
  const format = useFormat();
  const instanceQuery = useInstance();
  const instance = instanceQuery.data;
  const iid = useContext(InstanceIdContext);
  const refetchHealth = useRef<(() => void) | null>(null);
  const stream = useStreamControls();
  const announce = useAnnounce();
  const freshness = useFreshness({ announce });
  const { connection } = freshness;

  function retryNow(): void {
    stream?.retryNow();
    void instanceQuery.refetch();
    refetchHealth.current?.();
  }

  const needsRetry = connection.state === 'reconnecting' || connection.state === 'offline';
  const title = instance?.title ?? t('shell.appTitle');
  // The task name is shown only when it adds something: a title that is the task name already says it.
  const slug = instance !== undefined && instance.slug !== instance.title ? instance.slug : null;
  return (
    <header className="topbar">
      {iid === null ? null : <HealthPoll refetchRef={refetchHealth} />}
      <div className="topbar__identity">
        <p className="topbar__title" title={title}>
          {title}
        </p>
        {slug === null ? null : (
          <p className="topbar__task" title={slug}>
            {slug}
          </p>
        )}
      </div>
      <div className="topbar__status">
        <LiveControl freshness={freshness} />
        {iid !== null && instance?.kind === 'user' ? <AgentControl /> : null}
        {connection.stale && connection.ageMs !== null ? (
          <span className="topbar__age">{t('topbar.updatedAgo', { age: format.age(connection.ageMs / 1000) })}</span>
        ) : null}
        {needsRetry ? (
          <Button icon="refresh" onClick={retryNow}>
            {t('common.retryNow')}
          </Button>
        ) : (
          <Button
            variant="icon"
            icon="refresh"
            aria-label={t('topbar.refresh')}
            title={t('topbar.refresh')}
            onClick={retryNow}
          />
        )}
        {instance === undefined ? null : <UserMenu />}
      </div>
    </header>
  );
}
