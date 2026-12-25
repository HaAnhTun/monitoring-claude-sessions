// The newest lines of the audit of agent control (ADR 0118): metadata only. The action and the outcome are the words of the log
// itself; a line of read-only or refused calls stands for as many as its count says.
import type { ControlAuditLine } from '@mcs/shared';

import { DataTable, type Column, type DataCard } from '../components/DataTable.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { RelativeTime } from '../components/RelativeTime.tsx';
import { describeControlError } from '../data/hooks/useControlActions.ts';
import { useControlAudit } from '../data/hooks/useControlAudit.ts';
import { useT } from '../i18n/context.ts';
import { ServerText } from '../i18n/ServerText.tsx';

export function ActivityTable({ lines }: { lines: readonly ControlAuditLine[] }) {
  const t = useT();
  if (lines.length === 0) return <EmptyState title={t('control.activity.empty')} announce={false} />;
  const text = (value: string | null) => (value === null ? null : <ServerText>{value}</ServerText>);
  const columns: Column<ControlAuditLine>[] = [
    { id: 'time', header: t('control.activity.time'), cell: (line) => <RelativeTime iso={line.t} mode="both" /> },
    { id: 'verb', header: t('control.activity.verb'), cell: (line) => text(line.verb) },
    { id: 'outcome', header: t('control.activity.outcome'), cell: (line) => text(line.outcome) },
    { id: 'grant', header: t('control.grants.label'), cell: (line) => text(line.label) },
    { id: 'session', header: t('control.activity.session'), cell: (line) => text(line.session) },
    { id: 'count', header: t('control.activity.count'), cell: (line) => line.count, numeric: true },
  ];
  const card = (line: ControlAuditLine): DataCard => ({
    title: text(line.verb),
    end: text(line.outcome),
    meta: columns
      .filter((column) => column.id !== 'verb' && column.id !== 'outcome')
      .map((column) => (
        <div key={column.id} className="control-fact">
          <span className="muted">{column.header}</span> {column.cell(line)}
        </div>
      )),
  });
  return (
    <DataTable
      caption={t('control.activity')}
      columns={columns}
      rows={lines.toReversed()}
      rowKey={(line) => String(line.seq)}
      card={card}
    />
  );
}

/** The table over the audit of the server: it is asked for when the table appears. */
export function ConnectedActivityTable() {
  const t = useT();
  const audit = useControlAudit(true);
  if (audit.error !== null) {
    return (
      <p role="alert" className="dialog__error">
        {describeControlError(audit.error, t)}
      </p>
    );
  }
  return audit.data === undefined ? (
    <p role="status">{t('common.loading')}</p>
  ) : (
    <ActivityTable lines={audit.data.lines} />
  );
}
