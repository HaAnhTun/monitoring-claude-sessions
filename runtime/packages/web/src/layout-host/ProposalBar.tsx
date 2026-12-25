// The change that waits for the person (ADR 0127), in the layout bar: who proposed it, the request as text, what it changes and
// what the proposer assumed, with Preview, Apply and Reject. Only the person applies, and what is applied is the candidate that
// was shown (its hash). The request, the assumptions and the permissions are text of another program: drawn as text only.
// Apply is also the consent to what a new or changed data panel reads (ADR 0131), so the bar says it for each of them. Those
// lines come from the detail of the proposal, so Apply waits until the detail of this candidate has loaded. The preview banner
// offers the same Apply, with the same lines and the same wait.
import {
  PENDING_CHANGES_MAX,
  describeDataPanel,
  validateDataPanelConfig,
  type DataPanelDescription,
  type Finding,
  type LayoutChange,
  type PendingSummary,
  type Proposal,
} from '@mcs/shared/layout';
import { useEffect, useId, useRef } from 'react';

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

/**
 * Whether a detail is the one of the waiting proposal: the candidate Apply sends, and the changes as the summary lists them.
 * The changes are told against the served layout, so a detail read before that changed may leave a data panel out.
 */
function describes(proposal: Proposal, pending: PendingSummary): boolean {
  const changes = proposal.changes.slice(0, PENDING_CHANGES_MAX);
  return (
    proposal.candidateHash === pending.candidateHash &&
    changes.length === pending.changes.length &&
    changes.every((change, index) => {
      const listed = pending.changes[index];
      return change.kind === listed?.kind && change.panel === listed.panel;
    })
  );
}

/** Why Apply waits for the detail of a proposal. */
export type DetailWait = 'loading' | 'notLoaded';

/**
 * The detail of a proposal, which holds the lines a person reads before Apply. `pending` is the summary that waits, `null` when
 * the proposal is not that one: there is nothing to compare its detail with then. `proposal` is undefined while there is none
 * that may be read out, and `wait` says why; an outdated one is read again.
 */
export function useProposalDetail(pid: string, pending: PendingSummary | null) {
  const { data, isError, isFetching, refetch } = usePreviewProposal(pid);
  // one that is no longer pending blocks Apply by its status, whatever it lists
  const outdated = pending !== null && data?.status === 'pending' && !describes(data, pending);
  const candidateHash = pending?.candidateHash;
  const changes = pending?.changes;
  useEffect(() => {
    if (outdated) void refetch();
  }, [outdated, candidateHash, changes, refetch]);
  const proposal = outdated ? undefined : data;
  let wait: DetailWait | null = null;
  if (proposal === undefined) wait = isFetching || (data === undefined && !isError) ? 'loading' : 'notLoaded';
  return { proposal, status: data?.status, wait, isError, isFetching, refetch };
}

/** Says why Apply waits; `id` is the description of the Apply button. */
export function DetailWaitLine({ id, wait }: { id: string; wait: DetailWait }) {
  const t = useScopedT(messages);
  return (
    <p id={id} className={wait === 'loading' ? 'muted' : 'lhost-proposal__warning'}>
      {t(`proposal.${wait}`)}
    </p>
  );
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

interface DataReading {
  readonly panel: string;
  readonly reads: DataPanelDescription;
}

/** The data panels the proposal adds or reconfigures. A config that is not valid has no line: it blocks Apply instead. */
function dataReadings(proposal: Proposal | undefined): DataReading[] {
  const doc = proposal?.doc;
  if (proposal === undefined || doc === undefined || doc === null) return [];
  return proposal.changes.flatMap(({ kind, panel }) => {
    if (kind !== 'added' && kind !== 'configured') return [];
    const instance = Object.hasOwn(doc.panels, panel) ? doc.panels[panel] : undefined;
    if (instance?.use !== 'caw.data') return [];
    const { config } = validateDataPanelConfig(instance.config);
    return config === null ? [] : [{ panel, reads: describeDataPanel(config) }];
  });
}

/** What each panel would read, from the facts of its config; the names in it are text of another program. */
function DataReadings({ readings }: { readings: readonly DataReading[] }) {
  const t = useScopedT(messages);
  const line = ({ panel, reads }: DataReading): string => {
    const { source, refreshSeconds, fields, query } = reads;
    const dataClass = t(`proposal.data.${reads.dataClass}`);
    return [
      t('proposal.data.line', { panel, source, dataClass, seconds: refreshSeconds }),
      fields.length === 0 ? t('proposal.data.rows') : t('proposal.data.fields', { fields: fields.join(', ') }),
      ...(query.length === 0 ? [] : [t('proposal.data.query', { query: query.join(', ') })]),
    ].join(' ');
  };
  return (
    <ul aria-label={t('proposal.data.list')}>
      {readings.map((reading) => (
        <li key={reading.panel} className="lhost-proposal__text">
          {line(reading)}
        </li>
      ))}
    </ul>
  );
}

/** What Apply consents to beside the changes: what the proposer assumed, the permissions that are added and what is read. */
export function ConsentLines({ proposal }: { proposal: Proposal | undefined }) {
  const t = useScopedT(messages);
  const assumptions = proposal?.assumptions ?? [];
  const permissions = proposal?.permissions ?? [];
  const readings = dataReadings(proposal);
  return (
    <>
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
      {readings.length === 0 ? null : <DataReadings readings={readings} />}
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
  const { proposal, status, wait, refetch } = useProposalDetail(pending.id, pending);
  const waitId = useId();
  const previewButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (claimFocus()) previewButton.current?.focus();
  }, [claimFocus]);

  const { candidateHash, request, source } = pending;
  const blocked = blockedOf({ errors: pending.findings.errors, candidateHash }, status);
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
      <ConsentLines proposal={proposal} />
      {blocked === 'stale' ? <p className="lhost-proposal__warning">{t('proposal.stale')}</p> : null}
      {blocked === 'invalid' ? <Problems count={pending.findings.errors} findings={proposal?.findings ?? []} /> : null}
      {wait === null ? null : <DetailWaitLine id={waitId} wait={wait} />}
      <div className="lhost-actions">
        {wait === 'notLoaded' ? (
          <Button icon="refresh" onClick={() => void refetch()}>
            {t('proposal.retry')}
          </Button>
        ) : null}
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
          disabled={busy !== null || blocked !== null || wait !== null}
          aria-describedby={wait === null ? undefined : waitId}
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
