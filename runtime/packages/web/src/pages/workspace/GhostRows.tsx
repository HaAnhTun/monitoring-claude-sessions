// Sessions that are not running and can come back (ADR 0113): the dimmed rows of one folder, or of the folders that have no row.
// Every button is an item of the roving list; one that cannot act says so with `aria-disabled` and keeps the focus, and its
// description is the reason. A row is named by its folder; its title is text of the server. Props only.
import { useId } from 'react';

import { Button } from '../../components/Button.tsx';
import { useNow } from '../../components/RelativeTime.tsx';
import { describeApiError } from '../../data/api-errors.ts';
import { useFormat, useT } from '../../i18n/context.ts';
import { ServerText } from '../../i18n/ServerText.tsx';
import type { GhostRow } from '../../lib/restore-view.ts';

export interface GhostActions {
  restoreOne: (id: string) => void;
  forget: (ids: readonly string[]) => void;
  /** Opens the resume dialog for a copy of the session. */
  resumeCopy: (sessionId: string) => void;
}

function Ghost({ row, actions }: { row: GhostRow; actions: GhostActions }) {
  const t = useT();
  const format = useFormat();
  const now = useNow();
  const detailId = useId();
  const stateId = useId();
  const { entry, title, activeAt, state } = row;
  const at = activeAt ?? entry.lastSeenAt;
  const time = format.relative(at, now) || at;
  let status: string | null = null;
  if (state.kind === 'checking') status = t('workspace.restore.row.checking');
  else if (state.kind === 'queued') status = t('workspace.restore.row.waiting');
  else if (state.kind === 'starting') status = t('workspace.session.starting');
  else if (state.kind === 'blocked') status = t(`workspace.resume.reason.${state.reason}`);
  else if (state.kind === 'failed') status = describeApiError(state.error, t) ?? null;
  const busy = state.kind === 'queued' || state.kind === 'starting';
  const copy = state.kind === 'blocked' && state.copy;
  const disabled = state.kind === 'checking' || (state.kind === 'blocked' && !copy);
  let verb = t('workspace.restore.row.restore');
  if (copy) verb = t('workspace.dialog.resume.fork');
  else if (state.kind === 'failed') verb = t('common.retry');
  const forget = t('workspace.restore.row.forget');
  return (
    <li className="workspace-ghost">
      <div id={detailId} className="workspace-ghost__text">
        <span className="workspace-ghost__name">{entry.name}</span>
        {title === null ? (
          <span>{t('workspace.restore.row.notRunning')}</span>
        ) : (
          <ServerText className="workspace-ghost__title">{title}</ServerText>
        )}
        <span title={at}>
          {t(activeAt === null ? 'workspace.restore.row.lastSeen' : 'workspace.restore.row.lastActive', { time })}
        </span>
        {entry.origin === 'ended' ? <span>{t('workspace.restore.row.endedUnexpectedly')}</span> : null}
        {status === null ? null : (
          <span id={stateId} className="workspace-ghost__state">
            {status}
          </span>
        )}
      </div>
      {busy ? null : (
        <div className="workspace-ghost__actions">
          <Button
            variant="quiet"
            data-nav-item=""
            data-nav-id={`restore:${entry.id}`}
            aria-label={[verb, entry.name].join(' ')}
            aria-disabled={disabled ? 'true' : undefined}
            aria-describedby={status === null ? detailId : stateId}
            onClick={() => {
              if (copy) actions.resumeCopy(entry.sessionId);
              else if (!disabled) actions.restoreOne(entry.id);
            }}
          >
            {verb}
          </Button>
          <Button
            variant="quiet"
            data-nav-item=""
            data-nav-id={`forget:${entry.id}`}
            aria-label={[forget, entry.name].join(' ')}
            aria-describedby={detailId}
            onClick={() => {
              actions.forget([entry.id]);
            }}
          >
            {forget}
          </Button>
        </div>
      )}
    </li>
  );
}

export interface GhostRowsProps {
  rows: readonly GhostRow[] | undefined;
  actions: GhostActions;
  /** The accessible name of the list, where it stands alone. */
  label?: string;
}

export function GhostRows({ rows, actions, label }: GhostRowsProps) {
  if (rows === undefined || rows.length === 0) return null;
  return (
    <ul className="plain workspace-ghosts" aria-label={label}>
      {rows.map((row) => (
        <Ghost key={row.entry.id} row={row} actions={actions} />
      ))}
    </ul>
  );
}
