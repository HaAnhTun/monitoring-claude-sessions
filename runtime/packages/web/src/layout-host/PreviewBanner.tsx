// What stands in the layout bar while a proposal is previewed (`?preview=<pid>`, ADR 0127): that terminals are frames, Apply
// and Reject of what is drawn, and Exit. A preview reads only; a proposal that is gone can only be left. Apply is the consent
// of the proposal bar, so the banner shows the same lines, and Apply waits until the detail they come from has been read for
// the layout that is served now (ADR 0131).
import type { LayoutGetResponse } from '@mcs/shared/layout';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { Button } from '../components/Button.tsx';
import { messages } from './i18n.ts';
import type { ActivePreview } from './layout-source.ts';
import { blockedOf, ConsentLines, DetailWaitLine, useProposalDetail, type DetailWait } from './ProposalBar.tsx';
import { useScopedT } from './scoped-i18n.ts';

/**
 * Whether the detail was read for what the page has now. The changes of a detail are told against the served layout, and a
 * previewed proposal need not be the one the summary describes, so every new answer of `GET /layout` asks for a new read.
 * `key`: `null` while there is nothing to read or to read against.
 */
function useReadSince(key: string | null, refetch: () => Promise<{ readonly isSuccess: boolean }>) {
  // how the last read made here ended; another read of the query does not count, and does not take a failure back
  const [last, setLast] = useState<{ readonly key: string | null; readonly ok: boolean } | null>(null);
  const latest = useRef(0);
  const read = useCallback(() => {
    latest.current += 1;
    const mine = latest.current;
    void refetch().then(({ isSuccess }) => {
      // a read that a later one replaced ends with that one's answer, possibly after it: it says nothing about `key`
      if (mine === latest.current) setLast({ key, ok: isSuccess });
    });
  }, [key, refetch]);
  useEffect(() => {
    if (key !== null) read();
  }, [key, read]);
  const ended = key !== null && last?.key === key ? last : null;
  return { done: ended?.ok === true, failed: ended?.ok === false, read };
}

export interface PreviewBannerProps {
  readonly preview: ActivePreview;
  /** The answer of `GET /layout`; `undefined` before the first one. */
  readonly snapshot: LayoutGetResponse | undefined;
  readonly busy: 'apply' | 'reject' | null;
  /** Answers true once, when the person entered the preview and the focus has to follow. */
  readonly claimFocus: () => boolean;
  readonly onApply: (pid: string, candidateHash: string) => void;
  readonly onReject: (pid: string) => void;
  readonly onExit: () => void;
}

export function PreviewBanner({ preview, snapshot, busy, claimFocus, onApply, onReject, onExit }: PreviewBannerProps) {
  const t = useScopedT(messages);
  const banner = useRef<HTMLElement>(null);
  useEffect(() => {
    if (claimFocus()) banner.current?.focus();
  }, [claimFocus]);

  const { pid, status, proposal } = preview;
  const shown = status === 'ready' ? proposal : undefined;
  const pending = snapshot?.pending?.id === pid ? snapshot.pending : null;
  const detail = useProposalDetail(pid, pending);
  const since = shown === undefined || snapshot === undefined ? null : `${pid} ${String(snapshot.revision)}`;
  const { done, failed, read } = useReadSince(since, detail.refetch);
  let wait: DetailWait | null = detail.wait;
  if (wait === null && (detail.isError || failed) && !detail.isFetching) wait = 'notLoaded';
  if (wait === null && (!done || detail.isFetching)) wait = 'loading';
  const waitId = useId();
  const errors = Math.max(
    shown?.findings.filter((finding) => finding.severity === 'error').length ?? 0,
    pending?.findings.errors ?? 0,
  );
  const candidateHash = shown?.candidateHash ?? null;
  const blocked = blockedOf({ errors, candidateHash }, shown?.status);
  return (
    <section ref={banner} tabIndex={-1} className="lhost-proposal" aria-label={t('preview.region')}>
      <p>{t(status === 'ready' ? 'preview.body' : `preview.${status}`)}</p>
      {shown === undefined ? null : <ConsentLines proposal={detail.proposal} />}
      {shown !== undefined && blocked === 'stale' ? (
        <p className="lhost-proposal__warning">{t('proposal.stale')}</p>
      ) : null}
      {shown === undefined || wait === null ? null : <DetailWaitLine id={waitId} wait={wait} />}
      <div className="lhost-actions">
        {shown === undefined ? null : (
          <>
            {wait === 'notLoaded' ? (
              <Button icon="refresh" onClick={read}>
                {t('proposal.retry')}
              </Button>
            ) : null}
            <Button
              variant="primary"
              loading={busy === 'apply'}
              disabled={busy !== null || blocked !== null || wait !== null}
              aria-describedby={wait === null ? undefined : waitId}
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
