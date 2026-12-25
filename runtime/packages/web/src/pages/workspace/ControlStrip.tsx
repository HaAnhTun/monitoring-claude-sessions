// The strip over the terminal of a session that agent control has touched (ADR 0116): which grant controls it, how much of the
// grant is used and when it ends, and the two ways for a person to stop it. After a take over it says that no grant can use the
// session. A submitted prompt is announced, never quoted.
import type { ControlView } from '@mcs/shared';
import { useEffect, useEffectEvent, useRef, type RefObject } from 'react';

import { Button } from '../../components/Button.tsx';
import { RelativeTime } from '../../components/RelativeTime.tsx';
import { describeControlError, useControlActions } from '../../data/hooks/useControlActions.ts';
import { useControlState } from '../../data/hooks/useControlState.ts';
import { useT } from '../../i18n/context.ts';
import { ServerText } from '../../i18n/ServerText.tsx';
import { controlledBy } from '../../lib/control-view.ts';
import { useAnnounce } from '../../state/announcer.tsx';

export interface ControlStripProps {
  view: ControlView;
  /** The terminal the strip stands over. */
  name: string;
  /** A request runs: the buttons wait. */
  busy: boolean;
  /** Why the last request failed, in words. */
  error: string | null;
  onTakeOver: () => void;
  onPause: () => void;
  /** Takes the focus when a button is pressed: the button, or the whole strip, is gone after the answer. */
  returnFocusRef?: RefObject<HTMLElement | null> | undefined;
}

export function ControlStrip(props: ControlStripProps) {
  const { view, name, busy, error, onTakeOver, onPause, returnFocusRef } = props;
  const act = (run: () => void) => (): void => {
    returnFocusRef?.current?.focus();
    run();
  };
  const t = useT();
  const announce = useAnnounce();
  const taken = view.takenOver.includes(name);
  const found = taken ? null : controlledBy(view, name);

  const promptedAt = found?.session.lastPromptAt ?? null;
  // what was there when the strip appeared is old news
  const said = useRef(promptedAt);
  const sayPrompted = useEffectEvent((): void => {
    announce(t('control.strip.prompted'), { force: true });
  });
  useEffect(() => {
    if (promptedAt !== null && said.current !== promptedAt) sayPrompted();
    said.current = promptedAt;
  }, [promptedAt]);

  if (!taken && found === null) return null;
  return (
    <section className="workspace-control" aria-label={t('control.drawer.title')}>
      {found === null ? (
        <p>{t('control.strip.takenOver')}</p>
      ) : (
        <>
          <p className="workspace-control__facts">
            <span>
              {t('control.strip.by')} <ServerText className="workspace-control__label">{found.grant.label}</ServerText>
            </span>
            <span>
              {t('control.grants.prompts')}{' '}
              {t('control.grants.used', { used: found.grant.used.prompts, max: found.grant.budgets.maxPrompts })}
            </span>
            <span>
              {t('control.grants.expires')} <RelativeTime iso={found.grant.expiresAt} />
            </span>
          </p>
          <Button aria-label={t('control.strip.takeOver.name', { name })} disabled={busy} onClick={act(onTakeOver)}>
            {t('control.strip.takeOver')}
          </Button>
          {view.mode === 'on' ? (
            <Button disabled={busy} onClick={act(onPause)}>
              {t('control.pause')}
            </Button>
          ) : null}
        </>
      )}
      {error === null ? null : (
        <p role="alert" className="dialog__error">
          {error}
        </p>
      )}
    </section>
  );
}

/** The strip over the data of the page. Nothing is drawn until the state of agent control is known. */
export function ConnectedControlStrip({ name, returnFocusRef }: Pick<ControlStripProps, 'name' | 'returnFocusRef'>) {
  const t = useT();
  const { data: view } = useControlState();
  const actions = useControlActions();
  if (view === undefined) return null;
  return (
    <ControlStrip
      view={view}
      name={name}
      returnFocusRef={returnFocusRef}
      busy={actions.isPending}
      error={actions.error === null ? null : describeControlError(actions.error, t)}
      onTakeOver={() => {
        actions.takeOver(name);
      }}
      onPause={actions.pause}
    />
  );
}
