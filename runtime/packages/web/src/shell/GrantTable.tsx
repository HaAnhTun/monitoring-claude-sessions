import { Button } from '../components/Button.tsx';
import { DataTable, type Column, type DataCard } from '../components/DataTable.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { Meter } from '../components/Meter.tsx';
import { RelativeTime } from '../components/RelativeTime.tsx';
import { useT } from '../i18n/context.ts';
import { ServerText } from '../i18n/ServerText.tsx';
import type { GrantRow } from '../lib/control-view.ts';

export interface GrantTableProps {
  rows: GrantRow[];
  /** A request runs: nothing else is asked for. */
  busy: boolean;
  onRevoke: (id: string) => void;
}

/** The live grants of agent control (ADR 0116): who holds each, what it may do in words, what it has used, and Revoke. */
export function GrantTable({ rows, busy, onRevoke }: GrantTableProps) {
  const t = useT();
  if (rows.length === 0) return <EmptyState title={t('control.grants.empty')} announce={false} />;

  const meter = (label: string, budget: { used: number; max: number }) => (
    <Meter
      label={label}
      pct={budget.max === 0 ? 0 : (budget.used / budget.max) * 100}
      valueText={t('control.grants.used', budget)}
    />
  );
  const columns: Column<GrantRow>[] = [
    { id: 'label', header: t('control.grants.label'), cell: (row) => <ServerText>{row.label}</ServerText> },
    {
      id: 'holder',
      header: t('control.grants.holder'),
      cell: (row) => (row.holder === null ? t('control.grants.holder.script') : <ServerText>{row.holder}</ServerText>),
    },
    {
      id: 'verbs',
      header: t('control.grants.verbs'),
      cell: (row) => row.verbs.map((verb) => t(`control.verb.${verb}`)).join(', '),
    },
    {
      id: 'prompts',
      header: t('control.grants.prompts'),
      cell: (row) => meter(t('control.grants.prompts'), row.prompts),
    },
    {
      id: 'sessions',
      header: t('control.grants.sessions'),
      cell: (row) => meter(t('control.grants.sessions'), row.sessions),
    },
    { id: 'expires', header: t('control.grants.expires'), cell: (row) => <RelativeTime iso={row.expiresAt} /> },
    { id: 'lastUse', header: t('control.grants.lastUse'), cell: (row) => <RelativeTime iso={row.lastUsedAt} /> },
    {
      id: 'revoke',
      header: t('control.grants.revoke'),
      cell: (row) => (
        <Button
          aria-label={t('control.grants.revoke.name', { label: row.label })}
          disabled={busy}
          onClick={() => {
            onRevoke(row.id);
          }}
        >
          {t('control.grants.revoke')}
        </Button>
      ),
    },
  ];
  // Below 900 px a row is a card: the name with Revoke beside it, so that the action never scrolls out of view.
  const card = (row: GrantRow): DataCard => ({
    title: <ServerText>{row.label}</ServerText>,
    end: columns.at(-1)?.cell(row),
    meta: columns.slice(1, -1).map((column) => (
      <div key={column.id} className="control-fact">
        <span className="muted">{column.header}</span> {column.cell(row)}
      </div>
    )),
  });
  return (
    <DataTable
      caption={t('control.grants.heading')}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      card={card}
    />
  );
}
