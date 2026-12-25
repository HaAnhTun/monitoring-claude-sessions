// The body of `caw.terminal`: the terminal pane of the Workspace for the selected session or for the session of a slot, behind
// the size floor. The first terminal of the page (heading level 1) shares the heading and the view handle of the page, so a
// route change focuses its name and the `t` key reaches it; any other keeps refs of its own. It tells the host what its view
// shows and how many sockets of it are open, for the render report (ADR 0122). This folder and `projects/` are the only panels
// that may use the session flows.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../components/Button.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { useLinkedSessions } from '../../data/hooks/useFolders.ts';
import { useTerminalState } from '../../data/hooks/useTerminalState.ts';
import { rowStateOf, type EndedInfo, type LiveSession } from '../../lib/workspace-view.ts';
import { TERMINAL_FLOOR_PX } from '../../layout-host/constants.ts';
import { messages as hostMessages } from '../../layout-host/i18n.ts';
import { useRenderView, type ViewFact } from '../../layout-host/render-facts.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import { SlotPicker } from '../../layout-host/SlotPicker.tsx';
import { useSlotBindings } from '../../layout-host/useSlotBindings.ts';
import { TerminalPane, type TerminalPaneProps } from '../../pages/workspace/TerminalPane.tsx';
import { useWorkspaceSessionContext } from '../../pages/workspace/WorkspaceSessionContext.tsx';
import { terminalSocketUrl } from '../../terminal/protocol.ts';
import { TerminalSeamsContext, useTerminalSeams, type TerminalSeams } from '../../terminal/seams.ts';
import type { TerminalViewHandle } from '../../terminal/TerminalView.tsx';
import type { TerminalSocket } from '../../terminal/ws-client.ts';
import type { PanelHost, PanelProps } from '../types.ts';
import { messages } from './i18n.ts';
import { TerminalSizeGate } from './TerminalSizeGate.tsx';

export interface TerminalConfig {
  readonly bind: 'selected' | 'slot';
  /** Set while `bind` is `slot`. */
  readonly slot?: string | undefined;
}

/** The open sockets with the address each one was made for, which says the session it is of. */
type OpenSockets = ReadonlyMap<TerminalSocket, string>;

const NO_SOCKETS: OpenSockets = new Map();

/** The seams of the views below, with the list of their sockets that are open now. The same object as long as the seams are. */
function useCountedSeams() {
  const seams = useTerminalSeams();
  const [open, setOpen] = useState(NO_SOCKETS);
  const counted = useMemo<TerminalSeams>(
    () => ({
      ...seams,
      createSocket: (options) => {
        const socket = seams.createSocket(options);
        socket.subscribe(() => {
          const isOpen = socket.snapshot().status === 'open';
          setOpen((last) => {
            if (last.has(socket) === isOpen) return last;
            const next = new Map(last);
            if (isOpen) next.set(socket, options.url);
            else next.delete(socket);
            return next;
          });
        });
        return socket;
      },
    }),
    [seams],
  );
  return { seams: counted, open };
}

interface Instance {
  readonly instanceId: string;
  /** The open sockets of the views of this instance. */
  readonly open: OpenSockets;
}

interface Shown {
  /** The session the pane shows and that still runs; `null` for none. */
  readonly session: string | null;
  /** The page does not know yet what the pane shows. */
  readonly pending: boolean;
  /** The pane is not mounted: its box is under the size floor. */
  readonly closed: boolean;
}

/** The socket of a session shown before stays open until its view is cleaned up, so only those of `session` count. */
function attachedTo(open: OpenSockets, session: string | null): number {
  if (session === null) return 0;
  const url = terminalSocketUrl(session, window.location);
  return [...open.values()].filter((of) => of === url).length;
}

/** A view that has not had its socket yet is loading; one that lost it says so by the count of zero. */
function useViewReport({ instanceId, open }: Instance, { session, pending, closed }: Shown): void {
  // the session of the mounted view: none, or a pane kept unmounted, has none
  const viewed = closed ? null : session;
  const attached = attachedTo(open, viewed);
  // kept only while the view stays on that session: another one, or a view mounted anew, waits for its own socket
  const [opened, setOpened] = useState<string | null>(null);
  const had = viewed !== null && (attached > 0 || opened === viewed);
  const nextOpened = had ? viewed : null;
  if (opened !== nextOpened) setOpened(nextOpened);
  let state: ViewFact['state'] = had ? 'shown' : 'loading';
  if (session === null || closed) state = 'empty';
  if (pending) state = 'loading';
  useRenderView(instanceId, state, state === 'shown' ? attached : 0);
}

/** Says that the gate keeps the pane unmounted, while the notice that stands in for it is shown. */
function GateClosed({ onClosed }: { onClosed: (closed: boolean) => void }) {
  useLayoutEffect(() => {
    onClosed(true);
    return () => {
      onClosed(false);
    };
  }, [onClosed]);
  return null;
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
  onClosed,
  ...pane
}: Omit<TerminalPaneProps, 'headingLevel' | 'domId' | 'inert'> & {
  host: PanelHost;
  headingRef: ReturnType<typeof usePaneRefs>['headingRef'];
  onClosed: (closed: boolean) => void;
}) {
  const t = useScopedT(messages);
  const { headingLevel, domId, inert } = host;
  return (
    <TerminalSizeGate
      domId={domId}
      notice={
        <>
          <GateClosed onClosed={onClosed} />
          <EmptyState icon="terminal" title={t('smallTitle')} headingLevel={headingLevel} titleRef={headingRef}>
            <p>{t('smallBody', TERMINAL_FLOOR_PX)}</p>
          </EmptyState>
        </>
      }
    >
      <TerminalPane {...pane} headingRef={headingRef} headingLevel={headingLevel} domId={domId} inert={inert} />
    </TerminalSizeGate>
  );
}

function SelectedTerminal({ host, instance }: { host: PanelHost; instance: Instance }) {
  const { pane } = useWorkspaceSessionContext();
  const { primary, viewRef, headingRef, toggleRef } = usePaneRefs(host);
  const [closed, setClosed] = useState(false);
  const { state } = pane;
  useViewReport(instance, {
    session: state.kind === 'terminal' && state.ended === null && !pane.gone ? state.session.name : null,
    pending: state.kind === 'loading',
    closed,
  });
  return (
    <GatedPane
      {...pane}
      {...(primary ? {} : { toggleRef, list: null, onOpenList: undefined })}
      host={host}
      headingRef={headingRef}
      viewRef={viewRef}
      onClosed={setClosed}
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

function SlotTerminal({ slot, host, instance }: { slot: string; host: PanelHost; instance: Instance }) {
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
  const [closed, setClosed] = useState(false);
  const refused = pane.state.kind === 'locked' || pane.state.kind === 'unavailable' || pane.state.kind === 'error';
  useViewReport(instance, {
    session: refused || view.ended !== null || view.gone ? null : (shown?.name ?? null),
    pending:
      !refused && shown === null && (bindings.status === 'loading' || (bound !== undefined && sessions === undefined)),
    closed,
  });
  const own = {
    ...pane,
    ...(primary ? {} : { toggleRef, list: null, onOpenList: undefined }),
    onClosed: setClosed,
  };

  // a page that is locked, or has no terminal, says so here as everywhere
  if (pane.state.kind === 'locked' || pane.state.kind === 'unavailable' || pane.state.kind === 'error') {
    return <GatedPane {...own} host={host} headingRef={headingRef} viewRef={viewRef} />;
  }

  const bar = (children: ReactNode) =>
    host.inert || bindings.status !== 'ready' ? null : <div className="lhost-slot__bar">{children}</div>;
  const failure = bindings.failed ? <p role="alert">{ht('slot.failed')}</p> : null;

  if (shown !== null) {
    return (
      <div className="lhost-termslot">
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
      <div className="workspace-pane" data-pane="unbound" id={host.domId} tabIndex={-1}>
        <p className="workspace-pane__loading" role="status">
          {ht('slot.loading')}
        </p>
      </div>
    );
  }

  const free = (sessions ?? []).flatMap((session) => (bindings.taken.has(session.name) ? [] : [session.name]));
  return (
    <div className="workspace-pane" data-pane="unbound" id={host.domId} tabIndex={-1}>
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

export default function TerminalPanel({ instanceId, config, host }: PanelProps<TerminalConfig>) {
  const { seams, open } = useCountedSeams();
  const instance = { instanceId, open };
  return (
    <TerminalSeamsContext value={seams}>
      {config.bind === 'slot' ? (
        <SlotTerminal key={config.slot} slot={config.slot ?? ''} host={host} instance={instance} />
      ) : (
        <SelectedTerminal host={host} instance={instance} />
      )}
    </TerminalSeamsContext>
  );
}
