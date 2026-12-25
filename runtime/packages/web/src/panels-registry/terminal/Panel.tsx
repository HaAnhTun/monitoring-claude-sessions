// The body of `caw.terminal`: the terminal pane of the Workspace for the selected session or for the session of a slot, behind
// the size floor. The first terminal of the page (heading level 1) shares the heading and the view handle of the page, so a
// route change focuses its name and the `t` key reaches it; any other keeps refs of its own. This folder and `projects/` are
// the only panels that may use the session flows.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../components/Button.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { useLinkedSessions } from '../../data/hooks/useFolders.ts';
import { useTerminalState } from '../../data/hooks/useTerminalState.ts';
import { rowStateOf, type EndedInfo, type LiveSession } from '../../lib/workspace-view.ts';
import { TERMINAL_FLOOR_PX } from '../../layout-host/constants.ts';
import { messages as hostMessages } from '../../layout-host/i18n.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import { SlotPicker } from '../../layout-host/SlotPicker.tsx';
import { useSlotBindings } from '../../layout-host/useSlotBindings.ts';
import { TerminalPane, type TerminalPaneProps } from '../../pages/workspace/TerminalPane.tsx';
import { useWorkspaceSessionContext } from '../../pages/workspace/WorkspaceSessionContext.tsx';
import type { TerminalViewHandle } from '../../terminal/TerminalView.tsx';
import type { PanelHost, PanelProps } from '../types.ts';
import { messages } from './i18n.ts';
import { TerminalSizeGate } from './TerminalSizeGate.tsx';

export interface TerminalConfig {
  readonly bind: 'selected' | 'slot';
  /** Set while `bind` is `slot`. */
  readonly slot?: string | undefined;
}

/** The refs of one pane: those of the page for the first terminal, its own for any other. Registers the focus handle. */
function usePaneRefs(host: PanelHost) {
  const { pane, primaryTerminalRef } = useWorkspaceSessionContext();
  const ownViewRef = useRef<TerminalViewHandle | null>(null);
  const ownHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const ownToggleRef = useRef<HTMLButtonElement | null>(null);
  const { headingLevel, registerHandle } = host;
  const primary = headingLevel === 1;
  const viewRef = primary ? primaryTerminalRef : ownViewRef;
  const headingRef = primary ? pane.headingRef : ownHeadingRef;

  useEffect(
    () =>
      registerHandle({
        focus: () => viewRef.current?.focus(),
        scrollToLatest: () => viewRef.current?.scrollToLatest(),
      }),
    [registerHandle, viewRef],
  );

  return { primary, viewRef, headingRef, toggleRef: ownToggleRef };
}

/** The pane behind the size floor, with the ids of its host. */
function GatedPane({
  host,
  headingRef,
  ...pane
}: Omit<TerminalPaneProps, 'headingLevel' | 'domId' | 'inert'> & {
  host: PanelHost;
  headingRef: ReturnType<typeof usePaneRefs>['headingRef'];
}) {
  const t = useScopedT(messages);
  const { headingLevel, domId, inert } = host;
  return (
    <TerminalSizeGate
      notice={
        <EmptyState icon="terminal" title={t('smallTitle')} headingLevel={headingLevel} titleRef={headingRef}>
          <p>{t('smallBody', TERMINAL_FLOOR_PX)}</p>
        </EmptyState>
      }
    >
      <TerminalPane {...pane} headingRef={headingRef} headingLevel={headingLevel} domId={domId} inert={inert} />
    </TerminalSizeGate>
  );
}

function SelectedTerminal({ host }: { host: PanelHost }) {
  const { pane } = useWorkspaceSessionContext();
  const { primary, viewRef, headingRef, toggleRef } = usePaneRefs(host);
  return (
    <GatedPane
      {...pane}
      {...(primary ? {} : { toggleRef, list: null, onOpenList: undefined })}
      host={host}
      headingRef={headingRef}
      viewRef={viewRef}
    />
  );
}

/**
 * The session the slot shows. A session that ends leaves its binding, so the slot keeps what it showed until the person
 * clears it or another session is bound: the screen and the ended banner stay.
 */
function useSlotSession(name: string | undefined, sessions: readonly LiveSession[] | undefined) {
  const [held, setHeld] = useState<LiveSession | null>(null);
  const [ended, setEnded] = useState<EndedInfo | null>(null);
  const live = sessions?.find((session) => session.name === name);
  const runs = held !== null && sessions?.some((session) => session.name === held.name) === true;
  const kept = held !== null && (name === held.name || (name === undefined && !runs)) ? held : null;
  const shown = live ?? kept;
  if (shown !== held) setHeld(shown);
  return {
    shown,
    ended: ended !== null && ended.name === shown?.name ? ended : null,
    gone: shown !== null && live === undefined && ended?.name !== shown.name,
    onEnded: setEnded,
    release: () => {
      setHeld(null);
      setEnded(null);
    },
  };
}

function SlotTerminal({ slot, host }: { slot: string; host: PanelHost }) {
  const t = useScopedT(messages);
  const ht = useScopedT(hostMessages);
  const { pane, eventsOpen } = useWorkspaceSessionContext();
  const { primary, viewRef, headingRef, toggleRef } = usePaneRefs(host);
  const bindings = useSlotBindings();
  const terminal = useTerminalState({ eventsOpen });
  const [picked, setPicked] = useState<string | null>(null);
  const sessions = terminal.data?.sessions;
  const bound = bindings.sessionOf(slot);
  const view = useSlotSession(bound, sessions);
  const { shown } = view;
  const link = shown?.link;
  const linked = useLinkedSessions(link?.transcript === 'tracked' && link.sessionId !== null ? [link.sessionId] : []);
  const monitor = useMemo(
    () => new Map((linked.data?.items ?? []).map((summary) => [summary.id, summary])),
    [linked.data],
  );
  const own = { ...pane, ...(primary ? {} : { toggleRef, list: null, onOpenList: undefined }) };

  // a page that is locked, or has no terminal, says so here as everywhere
  if (pane.state.kind === 'locked' || pane.state.kind === 'unavailable' || pane.state.kind === 'error') {
    return <GatedPane {...own} host={host} headingRef={headingRef} viewRef={viewRef} />;
  }

  const bar = (children: ReactNode) =>
    host.inert || bindings.status !== 'ready' ? null : <div className="lhost-slot__bar">{children}</div>;
  const failure = bindings.failed ? <p role="alert">{ht('slot.failed')}</p> : null;

  if (shown !== null) {
    return (
      <div className="lhost-slot">
        {bar(
          <>
            {failure}
            <Button
              variant="quiet"
              onClick={() => {
                view.release();
                bindings.clear(slot);
              }}
            >
              {ht('slot.clear')}
            </Button>
          </>,
        )}
        <GatedPane
          {...own}
          host={host}
          headingRef={headingRef}
          viewRef={viewRef}
          state={{
            kind: 'terminal',
            session: shown,
            row: rowStateOf(shown, monitor),
            focus: picked === shown.name,
            ended: view.ended,
          }}
          gone={view.gone}
          onEnded={view.onEnded}
        />
      </div>
    );
  }

  // a bound slot is not called empty before the list of live sessions is there
  if (bindings.status === 'loading' || (bound !== undefined && sessions === undefined)) {
    return (
      <div className="workspace-pane" data-pane="unbound">
        <p className="workspace-pane__loading" role="status">
          {ht('slot.loading')}
        </p>
      </div>
    );
  }

  const free = (sessions ?? []).flatMap((session) => (bindings.taken.has(session.name) ? [] : [session.name]));
  return (
    <div className="workspace-pane" data-pane="unbound">
      <EmptyState
        icon="terminal"
        title={t('unboundTitle', { slot })}
        headingLevel={host.headingLevel}
        titleRef={headingRef}
        secondary={
          host.inert || bindings.status !== 'ready' || sessions === undefined ? undefined : (
            <SlotPicker
              sessions={free}
              onPick={(session) => {
                setPicked(session);
                bindings.bind(slot, session);
              }}
            />
          )
        }
      >
        <p>{t('unboundBody')}</p>
        {bindings.status === 'off' ? <p>{ht('slot.needsLayout')}</p> : null}
        {failure}
      </EmptyState>
    </div>
  );
}

export default function TerminalPanel({ config, host }: PanelProps<TerminalConfig>) {
  return config.bind === 'slot' ? (
    <SlotTerminal key={config.slot} slot={config.slot ?? ''} host={host} />
  ) : (
    <SelectedTerminal host={host} />
  );
}
