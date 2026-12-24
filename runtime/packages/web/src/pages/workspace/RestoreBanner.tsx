// The offer to restore the sessions of the last run (ADR 0113), above the filter of the project column. A status region that
// never takes the focus: the offer, the progress of a run, and what a run could not restore. Its first button stays the same
// element through the three, so a person who started the run keeps the focus; a banner that leaves with the focus hands it on.
// Props only.
import { useCallback, useId, type RefObject } from 'react';

import { Button } from '../../components/Button.tsx';
import { useT } from '../../i18n/context.ts';
import type { RestoreBannerModel } from '../../lib/restore-view.ts';

export interface BannerActions {
  restoreAll: () => void;
  stopRun: () => void;
  retryFailed: () => void;
  dismissBanner: () => void;
}

export interface RestoreBannerProps {
  banner: RestoreBannerModel | null;
  actions: BannerActions;
  /** Takes the focus when the banner goes while the focus is inside it. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function RestoreBanner({ banner, actions, returnFocusRef }: RestoreBannerProps) {
  const t = useT();
  const titleId = useId();
  const noneId = useId();
  // The cleanup of a ref runs while the section is still in the document, so it can ask where the focus is. A run that restores
  // every row removes the focused button: the focus would fall to the document, where the overlay hears no Escape and no Tab.
  const section = useCallback(
    (element: HTMLElement | null) => () => {
      if (element?.contains(document.activeElement) === true) returnFocusRef?.current?.focus();
    },
    [returnFocusRef],
  );
  if (banner === null) return null;
  const { kind } = banner;
  const none = kind === 'offer' && banner.restorable === 0;
  let title: string;
  let first: { label: string; act: () => void };
  if (banner.kind === 'offer') {
    title = t('workspace.restore.title', { count: banner.count });
    first = { label: t('workspace.restore.all'), act: actions.restoreAll };
  } else if (banner.kind === 'running') {
    title = t('workspace.restore.progress', { done: banner.done, total: banner.total });
    first = { label: t('workspace.restore.stop'), act: actions.stopRun };
  } else {
    title = t('workspace.restore.failedSummary', { count: banner.failed.length });
    first = { label: t('workspace.restore.retryFailed'), act: actions.retryFailed };
  }
  return (
    <section ref={section} className="workspace-restore" role="status" aria-labelledby={titleId}>
      <h3 id={titleId} className="workspace-restore__title">
        {title}
      </h3>
      {banner.kind === 'offer' ? (
        <>
          <span className="chip tone-neutral workspace-restore__reason">
            {t(`workspace.restore.reason.${banner.reason}`)}
          </span>
          <p className="muted small">{t('workspace.restore.note')}</p>
        </>
      ) : null}
      {banner.kind === 'finished' && banner.limit ? (
        <p className="small">{t('workspace.restore.limitStopped')}</p>
      ) : null}
      {none ? (
        <p id={noneId} className="muted small">
          {t('workspace.restore.noneRestorable')}
        </p>
      ) : null}
      <div className="workspace-restore__actions">
        <Button
          key="first"
          variant={kind === 'running' ? 'default' : 'primary'}
          aria-disabled={none ? 'true' : undefined}
          aria-describedby={none ? noneId : undefined}
          onClick={() => {
            if (!none) first.act();
          }}
        >
          {first.label}
        </Button>
        {kind === 'running' ? null : (
          <Button key="dismiss" variant="quiet" onClick={actions.dismissBanner}>
            {t('workspace.restore.dismiss')}
          </Button>
        )}
      </div>
    </section>
  );
}
