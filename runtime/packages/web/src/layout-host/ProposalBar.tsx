// The change that waits for the person (ADR 0127), in the layout bar: who proposed it, the request as text, what it changes and
// what the proposer assumed, with Preview, Apply and Reject. Only the person applies, and what is applied is the candidate that
// was shown (its hash). The request, the assumptions and the permissions are text of another program: drawn as text only.
import type { Finding, LayoutChange, PendingSummary, Proposal } from '@mcs/shared/layout';
import { useEffect, useRef } from 'react';

import { Button } from '../components/Button.tsx';
import { ClampedText } from '../components/ClampedText.tsx';
import { Disclosure } from '../components/Disclosure.tsx';
import { usePreviewProposal } from '../data/hooks/usePreviewProposal.ts';
import { ServerText } from '../i18n/ServerText.tsx';
import { messages } from './i18n.ts';
import { useScopedT, type ScopedT } from './scoped-i18n.ts';

const REQUEST_CLAMP_CHARS = 300;
const PROBLEMS_SHOWN = 3;

export function changeWords(changes: readonly LayoutChange[], t: ScopedT<typeof messages>): string {
  if (changes.length === 0) return t('proposal.noChanges');
  return changes.map(({ kind, panel }) => t(`change.${kind}`, { panel })).join(', ');
}

/** Why the candidate cannot be applied, `null` when nothing says so. */
export function blockedOf(
  candidate: { readonly errors: number; readonly candidateHash: string | null },
  status: Proposal['status'] | undefined,
): 'stale' | 'invalid' | null {
  if (status !== undefined && status !== 'pending') return 'stale';
  return candidate.errors > 0 || candidate.candidateHash === null ? 'invalid' : null;
}

function Problem({ finding }: { finding: Finding }) {
  return (
    <li>
      <code>{finding.code}</code> <code>{finding.path}</code> <ServerText>{finding.message}</ServerText>
    </li>
  );
}

function Problems({ count, findings }: { count: number; findings: readonly Finding[] }) {
  const t = useScopedT(messages);
  const errors = findings.filter((finding) => finding.severity === 'error');
  const rest = errors.slice(PROBLEMS_SHOWN);
  const items = (list: readonly Finding[]) => (
    <ul>
      {list.map((finding) => (
        <Problem key={`${finding.code} ${finding.path}`} finding={finding} />
      ))}
    </ul>
  );
  return (
    <>
      <p className="lhost-proposal__warning">{t('proposal.invalid', { count: Math.max(1, count) })}</p>
      {items(errors.slice(0, PROBLEMS_SHOWN))}
      {rest.length === 0 ? null : (
        <Disclosure id="lhost-problems" label={t('proposal.moreProblems', { count: rest.length })}>
          {items(rest)}
        </Disclosure>
      )}
    </>
  );
}

export interface ProposalBarProps {
  readonly pending: PendingSummary;
  /** The write of this proposal that is in flight. */
  readonly busy: 'apply' | 'reject' | null;
  /** Answers true once, when the focus has to come back to Preview. */
  readonly claimFocus: () => boolean;
  readonly onPreview: () => void;
  readonly onApply: (candidateHash: string) => void;
  readonly onReject: () => void;
}

export function ProposalBar({ pending, busy, claimFocus, onPreview, onApply, onReject }: ProposalBarProps) {
  const t = useScopedT(messages);
  const proposal = usePreviewProposal(pending.id).data;
  const previewButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (claimFocus()) previewButton.current?.focus();
  }, [claimFocus]);

  const { candidateHash, request, source } = pending;
  const blocked = blockedOf({ errors: pending.findings.errors, candidateHash }, proposal?.status);
  const assumptions = proposal?.assumptions ?? [];
  const permissions = proposal?.permissions ?? [];
  return (
    <section className="lhost-proposal" aria-label={t('proposal.region')} aria-busy={busy !== null}>
      <p className="lhost-proposal__from">{t(`proposal.from.${source}`)}</p>
      {request === '' ? null : (
        <ClampedText
          id="lhost-request"
          text={request}
          clampChars={REQUEST_CLAMP_CHARS}
          render={(text) => <p className="lhost-proposal__text">{text}</p>}
        />
      )}
      <p className="muted">{changeWords(pending.changes, t)}</p>
      {assumptions.length === 0 ? null : (
        <Disclosure id="lhost-assumptions" label={t('proposal.assumptions', { count: assumptions.length })}>
          <ul>
            {assumptions.map((assumption, index) => (
              <li key={`${String(index)} ${assumption}`} className="lhost-proposal__text">
                {assumption}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {permissions.length === 0 ? null : (
        <>
          <p>{t('proposal.permissions')}</p>
          <ul>
            {permissions.map((permission) => (
              <li key={permission} className="lhost-proposal__text">
                {permission}
              </li>
            ))}
          </ul>
        </>
      )}
      {blocked === 'stale' ? <p className="lhost-proposal__warning">{t('proposal.stale')}</p> : null}
      {blocked === 'invalid' ? <Problems count={pending.findings.errors} findings={proposal?.findings ?? []} /> : null}
      <div className="lhost-actions">
        <Button
          ref={previewButton}
          disabled={busy !== null || candidateHash === null}
          onClick={() => {
            onPreview();
          }}
        >
          {t('proposal.preview')}
        </Button>
        <Button
          variant="primary"
          loading={busy === 'apply'}
          disabled={busy !== null || blocked !== null}
          onClick={() => {
            if (candidateHash !== null) onApply(candidateHash);
          }}
        >
          {t('proposal.apply')}
        </Button>
        <Button variant="quiet" loading={busy === 'reject'} disabled={busy !== null} onClick={onReject}>
          {t('proposal.reject')}
        </Button>
      </div>
    </section>
  );
}
