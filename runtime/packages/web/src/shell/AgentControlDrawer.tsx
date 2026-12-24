import type { ControlView } from '@mcs/shared';

import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { describeControlError, useControlActions } from '../data/hooks/useControlActions.ts';
import { useFormat, useT } from '../i18n/context.ts';
import { grantRows } from '../lib/control-view.ts';
import { GrantTable } from './GrantTable.tsx';

export interface AgentControlDrawerProps {
  view: ControlView;
  /** A request runs: the switch and the buttons wait. */
  busy: boolean;
  /** Why the last request failed, in words. */
  error: string | null;
  onSetMode: (mode: 'on' | 'off') => void;
  onPause: () => void;
  onResume: () => void;
  onRevoke: (id: string) => void;
  onClose: () => void;
}

/**
 * The drawer of agent control (ADR 0116): a native dialog at the right edge with the switch, Pause and the live grants. While the
 * switch is not off it also says when a sign-in link was last made, so that a person notices one they did not ask for. Nothing
 * here allows anything for good: every grant ends, and the app forgets them all when it stops.
 */
export function AgentControlDrawer({
  view,
  busy,
  error,
  onSetMode,
  onPause,
  onResume,
  onRevoke,
  onClose,
}: AgentControlDrawerProps) {
  const t = useT();
  const format = useFormat();
  const { mode, accessCodes } = view;
  return (
    <div className="control-drawer">
      <ConfirmDialog
        open
        title={t('control.drawer.title')}
        cancelLabel={t('common.close')}
        error={error}
        onCancel={onClose}
        onConfirm={onClose}
      >
        <label className="control-switch">
          <input
            type="checkbox"
            checked={mode !== 'off'}
            disabled={busy}
            onChange={(event) => {
              onSetMode(event.target.checked ? 'on' : 'off');
            }}
          />
          <span>{t('control.switch')}</span>
        </label>
        <p className="dialog__note">{t('control.switch.hint')}</p>
        {mode === 'off' || accessCodes.lastAt === null ? null : (
          <p className="dialog__note" role="status">
            {t('control.signInLink', { time: format.clock(accessCodes.lastAt, { seconds: false }) })}
          </p>
        )}
        {mode === 'paused' ? (
          <>
            <p className="control-paused">
              {t(view.pausedReason === 'audit_failed' ? 'control.paused.audit' : 'control.paused.human')}
            </p>
            {/* never disabled for a failed audit: resuming is what tries the audit again, and the server decides */}
            <Button disabled={busy} onClick={onResume}>
              {t('control.resume')}
            </Button>
          </>
        ) : null}
        <h3 className="control-heading">{t('control.grants.heading')}</h3>
        <GrantTable rows={grantRows(view)} busy={busy} onRevoke={onRevoke} />
        {mode === 'on' ? (
          <Button disabled={busy} onClick={onPause}>
            {t('control.pause')}
          </Button>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

/** The drawer over the data of the page. The shell loads this module, and with it the table and the writes, when it is opened. */
export function ConnectedAgentControlDrawer({ view, onClose }: { view: ControlView; onClose: () => void }) {
  const t = useT();
  const actions = useControlActions();
  return (
    <AgentControlDrawer
      view={view}
      busy={actions.isPending}
      error={actions.error === null ? null : describeControlError(actions.error, t)}
      onSetMode={actions.setMode}
      onPause={actions.pause}
      onResume={actions.resume}
      onRevoke={actions.revoke}
      onClose={onClose}
    />
  );
}
