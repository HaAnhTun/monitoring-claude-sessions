// What stands in the layout bar while a proposal is previewed (`?preview=<pid>`, ADR 0127): that terminals are frames, Apply
// and Reject of what is drawn, and Exit. A preview reads only; a proposal that is gone can only be left.
import { useEffect, useRef } from 'react';

import { Button } from '../components/Button.tsx';
import { messages } from './i18n.ts';
import type { ActivePreview } from './layout-source.ts';
import { blockedOf } from './ProposalBar.tsx';
import { useScopedT } from './scoped-i18n.ts';

export interface PreviewBannerProps {
  readonly preview: ActivePreview;
  readonly busy: 'apply' | 'reject' | null;
  /** Answers true once, when the person entered the preview and the focus has to follow. */
  readonly claimFocus: () => boolean;
  readonly onApply: (pid: string, candidateHash: string) => void;
  readonly onReject: (pid: string) => void;
  readonly onExit: () => void;
}

export function PreviewBanner({ preview, busy, claimFocus, onApply, onReject, onExit }: PreviewBannerProps) {
  const t = useScopedT(messages);
  const banner = useRef<HTMLElement>(null);
  useEffect(() => {
    if (claimFocus()) banner.current?.focus();
  }, [claimFocus]);

  const { pid, status, proposal } = preview;
  const shown = status === 'ready' ? proposal : undefined;
  const errors = shown?.findings.filter((finding) => finding.severity === 'error').length ?? 0;
  const candidateHash = shown?.candidateHash ?? null;
  const blocked = blockedOf({ errors, candidateHash }, shown?.status);
  return (
    <section ref={banner} tabIndex={-1} className="lhost-proposal" aria-label={t('preview.region')}>
      <p>{t(status === 'ready' ? 'preview.body' : `preview.${status}`)}</p>
      {shown !== undefined && blocked === 'stale' ? (
        <p className="lhost-proposal__warning">{t('proposal.stale')}</p>
      ) : null}
      <div className="lhost-actions">
        {shown === undefined ? null : (
          <>
            <Button
              variant="primary"
              loading={busy === 'apply'}
              disabled={busy !== null || blocked !== null}
              onClick={() => {
                if (candidateHash !== null) onApply(pid, candidateHash);
              }}
            >
              {t('proposal.apply')}
            </Button>
            <Button
              loading={busy === 'reject'}
              disabled={busy !== null}
              onClick={() => {
                onReject(pid);
              }}
            >
              {t('proposal.reject')}
            </Button>
          </>
        )}
        <Button variant="quiet" onClick={onExit}>
          {t('preview.exit')}
        </Button>
      </div>
    </section>
  );
}
