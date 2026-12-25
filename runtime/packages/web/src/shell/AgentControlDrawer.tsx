import type { ControlView } from '@mcs/shared';
import { lazy, Suspense, useId, useState, type ReactNode } from 'react';

import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Disclosure } from '../components/Disclosure.tsx';
import { describeControlError, useControlActions } from '../data/hooks/useControlActions.ts';
import { useFormat, useT } from '../i18n/context.ts';
import { grantRows } from '../lib/control-view.ts';
import { GrantTable } from './GrantTable.tsx';

const CreateGrantDialog = lazy(() =>
  import('./CreateGrantDialog.tsx').then((m) => ({ default: m.ConnectedCreateGrantDialog })),
);
const ActivityTable = lazy(() => import('./ActivityTable.tsx').then((m) => ({ default: m.ConnectedActivityTable })));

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
  /** Asks for the dialog that creates a grant. */
  onCreate: () => void;
  /** What happened, at the end of the drawer. */
  activity: ReactNode;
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
  onCreate,
  activity,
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
          <>
            {/* a grant is created only while the switch is on */}
            <Button onClick={onCreate}>{t('control.create')}</Button>{' '}
            <Button disabled={busy} onClick={onPause}>
              {t('control.pause')}
            </Button>
          </>
        ) : null}
        {activity}
      </ConfirmDialog>
    </div>
  );
}

/** The audit of agent control behind a button: its code and its lines come when it is opened. */
function Activity() {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <Disclosure id={id} label={t('control.activity')} open={open} onToggle={setOpen}>
      {open ? (
        <Suspense fallback={null}>
          <ActivityTable />
        </Suspense>
      ) : null}
    </Disclosure>
  );
}

/** The drawer over the data of the page. The shell loads this module, and with it the table and the writes, when it is opened. */
export function ConnectedAgentControlDrawer({ view, onClose }: { view: ControlView; onClose: () => void }) {
  const t = useT();
  const actions = useControlActions();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <AgentControlDrawer
        view={view}
        busy={actions.isPending}
        error={actions.error === null ? null : describeControlError(actions.error, t)}
        onSetMode={actions.setMode}
        onPause={actions.pause}
        onResume={actions.resume}
        onRevoke={actions.revoke}
        onClose={onClose}
        onCreate={() => {
          setCreating(true);
        }}
        activity={<Activity />}
      />
      {/* beside the drawer, not inside it: a dialog within a dialog would hand its Escape to the outer one */}
      {creating ? (
        <Suspense fallback={null}>
          <CreateGrantDialog
            launchUnprompted={view.launchUnprompted}
            onClose={() => {
              setCreating(false);
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
