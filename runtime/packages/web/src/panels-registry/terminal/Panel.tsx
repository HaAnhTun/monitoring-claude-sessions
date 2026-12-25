// The body of `caw.terminal`: the terminal pane of the Workspace for the selected session, behind the size floor, or the notice
// of a slot that holds no session. The first terminal of the page (heading level 1) shares the heading and the view handle of
// the page, so a route change focuses its name and the `t` key reaches it; any other keeps refs of its own. This folder and
// `projects/` are the only panels that may use the session flows.
import { useEffect, useRef } from 'react';

import { EmptyState } from '../../components/EmptyState.tsx';
import { TERMINAL_FLOOR_PX } from '../../layout-host/constants.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import { TerminalPane } from '../../pages/workspace/TerminalPane.tsx';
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

function SelectedTerminal({ host }: { host: PanelHost }) {
  const t = useScopedT(messages);
  const { pane, primaryTerminalRef } = useWorkspaceSessionContext();
  const ownViewRef = useRef<TerminalViewHandle | null>(null);
  const ownHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const ownToggleRef = useRef<HTMLButtonElement | null>(null);
  const { headingLevel, domId, inert, registerHandle } = host;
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

  return (
    <TerminalSizeGate
      notice={
        <EmptyState icon="terminal" title={t('smallTitle')} headingLevel={headingLevel} titleRef={headingRef}>
          <p>{t('smallBody', TERMINAL_FLOOR_PX)}</p>
        </EmptyState>
      }
    >
      <TerminalPane
        {...pane}
        {...(primary ? {} : { toggleRef: ownToggleRef, list: null, onOpenList: undefined })}
        headingRef={headingRef}
        viewRef={viewRef}
        headingLevel={headingLevel}
        domId={domId}
        inert={inert}
      />
    </TerminalSizeGate>
  );
}

function UnboundSlot({ slot, host }: { slot: string; host: PanelHost }) {
  const t = useScopedT(messages);
  return (
    <div className="workspace-pane" data-pane="unbound">
      <EmptyState icon="terminal" title={t('unboundTitle', { slot })} headingLevel={host.headingLevel}>
        <p>{t('unboundBody')}</p>
      </EmptyState>
    </div>
  );
}

export default function TerminalPanel({ config, host }: PanelProps<TerminalConfig>) {
  return config.bind === 'slot' ? (
    <UnboundSlot slot={config.slot ?? ''} host={host} />
  ) : (
    <SelectedTerminal host={host} />
  );
}
