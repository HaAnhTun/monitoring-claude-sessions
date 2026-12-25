// What the host frame draws above the layout (ADR 0126, 0127): the layout bar (the layout menu, and the change that waits or
// the preview of it), the New session control and, while no project list shows it, the "Needs you" strip, which no layout can
// take away. Nothing is drawn when there is nothing to say.
import { localize, type LayoutGetResponse, type MutationResponse } from '@mcs/shared/layout';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useLayoutMutations } from '../data/hooks/useLayoutMutations.ts';
import { useI18n, useT } from '../i18n/context.ts';
import { attentionPrefsOf } from '../lib/prefs.ts';
import { stripOf } from '../lib/workspace-attention.ts';
import { NeedsYouStrip } from '../pages/workspace/NeedsYouStrip.tsx';
import { useAnnounce } from '../state/announcer.tsx';
import { useAttentionValue } from '../state/attention-context.ts';
import { usePrefs } from '../state/prefs-store.ts';
import { describeLayoutError } from './describe-layout-error.ts';
import { messages } from './i18n.ts';
import type { ActivePreview } from './layout-source.ts';
import { LayoutSwitcher } from './LayoutSwitcher.tsx';
import { NewSessionControl } from './NewSessionControl.tsx';
import { PreviewBanner } from './PreviewBanner.tsx';
import { changeWords, ProposalBar } from './ProposalBar.tsx';
import { useScopedT } from './scoped-i18n.ts';

function AttentionStrip() {
  const attention = useAttentionValue();
  const { prefs } = usePrefs();
  const model = useMemo(() => stripOf(attention.items), [attention.items]);
  return (
    <NeedsYouStrip model={model} titles={attentionPrefsOf(prefs).workspaceTitles} onMarkSeen={attention.markSeen} />
  );
}

export interface LayoutBarProps {
  /** `undefined` before the first answer of the server: only a preview can be shown then. */
  readonly snapshot: LayoutGetResponse | undefined;
  readonly preview: ActivePreview | null;
  readonly onPreview: (pid: string) => void;
  readonly onExitPreview: () => void;
  /** An apply changed the layout: the hash it produced. */
  readonly onApplied: (hash: string) => void;
}

type FocusTarget = 'proposal' | 'preview';

/** Every write of the bar goes through here, so it stays mounted while the answer arrives. */
export function LayoutBar({ snapshot, preview, onPreview, onExitPreview, onApplied }: LayoutBarProps) {
  const t = useScopedT(messages);
  const tShared = useT();
  const { locale } = useI18n();
  const announce = useAnnounce();
  const { apply, reject, switchTo, undo, reset, setEnabled } = useLayoutMutations();
  const [failure, setFailure] = useState<Error | null>(null);
  // the proposal bar takes no place while the layout is off
  const pending = snapshot?.enabled === true ? snapshot.pending : null;

  const announced = useRef(new Set<string>());
  useEffect(() => {
    if (pending === null || announced.current.has(pending.id)) return;
    announced.current.add(pending.id);
    announce(t('proposal.announce', { summary: changeWords(pending.changes, t) }));
  }, [pending, announce, t]);

  // where the focus goes when the proposal bar and the preview banner take each other's place
  const focusNext = useRef<FocusTarget | null>(null);
  const claim = useCallback((target: FocusTarget): boolean => {
    if (focusNext.current !== target) return false;
    focusNext.current = null;
    return true;
  }, []);
  const claimProposalFocus = useCallback(() => claim('proposal'), [claim]);
  const claimPreviewFocus = useCallback(() => claim('preview'), [claim]);

  const write = { onError: setFailure };
  const applyProposal = (pid: string, candidateHash: string): void => {
    setFailure(null);
    apply.mutate(
      { pid, candidateHash },
      {
        ...write,
        onSuccess: ({ applied, unchanged, snapshot: next }: MutationResponse) => {
          if (preview !== null) onExitPreview();
          if (applied && unchanged !== true) onApplied(next.hash);
        },
      },
    );
  };
  const rejectProposal = (pid: string): void => {
    setFailure(null);
    reject.mutate(
      { pid },
      {
        ...write,
        onSuccess: () => {
          if (preview !== null) onExitPreview();
        },
      },
    );
  };
  const busyOf = (pid: string): 'apply' | 'reject' | null => {
    if (apply.isPending && apply.variables.pid === pid) return 'apply';
    return reject.isPending && reject.variables.pid === pid ? 'reject' : null;
  };

  return (
    <div className="lhost-bar">
      {snapshot === undefined ? null : (
        <div className="lhost-bar__row">
          {snapshot.enabled ? <p className="lhost-bar__title">{localize(snapshot.document.title, locale)}</p> : null}
          <LayoutSwitcher
            snapshot={snapshot}
            onSwitch={(id) => {
              setFailure(null);
              switchTo.mutate({ id }, write);
            }}
            onUndo={() => {
              setFailure(null);
              undo.mutate({ baseHash: snapshot.hash }, write);
            }}
            onReset={(id) => {
              setFailure(null);
              reset.mutate({ id }, write);
            }}
            onEnabled={(enabled) => {
              setFailure(null);
              setEnabled.mutate({ enabled }, write);
            }}
          />
        </div>
      )}
      {failure === null ? null : (
        <p className="lhost-bar__error" role="alert">
          {describeLayoutError(failure, t, tShared)}
        </p>
      )}
      {preview !== null ? (
        <PreviewBanner
          preview={preview}
          snapshot={snapshot}
          busy={busyOf(preview.pid)}
          claimFocus={claimPreviewFocus}
          onApply={applyProposal}
          onReject={rejectProposal}
          onExit={() => {
            // with nothing pending no bar mounts to take the claim, and a later proposal would steal the focus
            focusNext.current = pending === null ? null : 'proposal';
            setFailure(null);
            onExitPreview();
          }}
        />
      ) : null}
      {preview === null && pending !== null ? (
        <ProposalBar
          key={pending.id}
          pending={pending}
          busy={busyOf(pending.id)}
          claimFocus={claimProposalFocus}
          onPreview={() => {
            focusNext.current = 'preview';
            setFailure(null);
            onPreview(pending.id);
          }}
          onApply={(candidateHash) => {
            applyProposal(pending.id, candidateHash);
          }}
          onReject={() => {
            rejectProposal(pending.id);
          }}
        />
      ) : null}
    </div>
  );
}

export interface HostChromeProps {
  /** Set while no project list shows the strip. */
  readonly strip: boolean;
  /** Set while no project list offers a new session. */
  readonly onNewSession?: (() => void) | undefined;
  /** The layout bar (proposals and the layout menu). */
  readonly bar?: ReactNode;
}

export function HostChrome({ strip, onNewSession, bar }: HostChromeProps) {
  if (!strip && onNewSession === undefined && bar === undefined) return null;
  return (
    <div className="lhost-chrome">
      {bar}
      {onNewSession === undefined ? null : <NewSessionControl onStart={onNewSession} />}
      {strip ? <AttentionStrip /> : null}
    </div>
  );
}
