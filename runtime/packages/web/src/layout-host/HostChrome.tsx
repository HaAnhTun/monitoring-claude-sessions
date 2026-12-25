// What the host frame draws above the layout (ADR 0126): the layout bar, the New session control and, while no project list
// shows it, the "Needs you" strip, which no layout can take away. Nothing is drawn when there is nothing to say.
import { useMemo, type ReactNode } from 'react';

import { attentionPrefsOf } from '../lib/prefs.ts';
import { stripOf } from '../lib/workspace-attention.ts';
import { NeedsYouStrip } from '../pages/workspace/NeedsYouStrip.tsx';
import { useAttentionValue } from '../state/attention-context.ts';
import { usePrefs } from '../state/prefs-store.ts';
import { NewSessionControl } from './NewSessionControl.tsx';

function AttentionStrip() {
  const attention = useAttentionValue();
  const { prefs } = usePrefs();
  const model = useMemo(() => stripOf(attention.items), [attention.items]);
  return (
    <NeedsYouStrip model={model} titles={attentionPrefsOf(prefs).workspaceTitles} onMarkSeen={attention.markSeen} />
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
