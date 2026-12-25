// A person creates a grant for a script (ADR 0116): a name, what it may do, where, for how long and how much of it, inside the hard
// caps. The answer carries the bearer once. It lives in the state of this dialog and nowhere else: no query, no mutation, no store,
// so closing the dialog is the end of it in this page.
import { CONTROL_LIMITS, CONTROL_VERBS, GRANT_LABEL_RE, type ControlCreateGrantBody } from '@mcs/shared';
import { useId, useRef, useState } from 'react';

import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { ApiError } from '../data/api-errors.ts';
import { describeControlError, useControlActions } from '../data/hooks/useControlActions.ts';
import { useFolders } from '../data/hooks/useFolders.ts';
import { useTerminalState } from '../data/hooks/useTerminalState.ts';
import { useFormat, useT } from '../i18n/context.ts';
import { ServerText } from '../i18n/ServerText.tsx';

export interface CreateGrantDialogProps {
  /** The folders a grant can name: their key goes to the server, their name is shown. */
  folders: readonly { key: string; name: string; path: string | null; canStart: boolean }[];
  /** The running terminals a grant can name. */
  sessions: readonly string[];
  /** New sessions would start without permission prompts, or with hooks off: only then is there something to allow. */
  launchUnprompted: boolean;
  /** Rejects with the `ApiError`, which the dialog says in words. */
  onCreate: (body: ControlCreateGrantBody) => Promise<{ bearer: string }>;
  onClose: () => void;
}

/** 15 minutes, 1 hour, 4 hours, 8 hours and a day. */
const LIVES = [900, 3600, 14_400, 28_800, 86_400];

/** The budgets of a grant: the message of each field, its value at the start and its range. */
const BUDGETS = [
  ['maxChildren', 'control.create.maxChildren', CONTROL_LIMITS.maxChildren, 0],
  ['maxLive', 'control.create.maxLive', CONTROL_LIMITS.maxLive, 0],
  ['maxPrompts', 'control.grants.prompts', CONTROL_LIMITS.maxPrompts, 0],
  ['promptsPerMinute', 'control.create.rate', CONTROL_LIMITS.promptsPerMinute, 1],
] as const;

type BudgetName = (typeof BUDGETS)[number][0];

const toggled = <T,>(list: readonly T[], item: T): T[] =>
  list.includes(item) ? list.filter((other) => other !== item) : [...list, item];

export function CreateGrantDialog({ folders, sessions, launchUnprompted, onCreate, onClose }: CreateGrantDialogProps) {
  const t = useT();
  const format = useFormat();
  const hintId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const [label, setLabel] = useState('');
  // the least a grant can do: a person asks for more
  const [verbs, setVerbs] = useState<ControlCreateGrantBody['verbs']>(['observe']);
  const [chosen, setChosen] = useState<string[]>([]);
  const [named, setNamed] = useState<string[]>([]);
  const [ttlSeconds, setTtlSeconds] = useState<number>(CONTROL_LIMITS.scriptTtlSeconds.default);
  const [budgets, setBudgets] = useState<Record<BudgetName, string>>({
    maxChildren: String(CONTROL_LIMITS.maxChildren.default),
    maxLive: String(CONTROL_LIMITS.maxLive.default),
    maxPrompts: String(CONTROL_LIMITS.maxPrompts.default),
    promptsPerMinute: String(CONTROL_LIMITS.promptsPerMinute.default),
  });
  const [unprompted, setUnprompted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bearer, setBearer] = useState<string | null>(null);

  // a folder without a known path, or one that is gone from the disk, cannot be granted
  const offered = folders.filter((folder) => folder.canStart && folder.path !== null);
  // what went away while the dialog was open has no box left to untick: it is neither sent nor counted
  const keys = chosen.filter((key) => offered.some((folder) => folder.key === key));
  const running = named.filter((name) => sessions.includes(name));
  const values: ControlCreateGrantBody['budgets'] = {
    maxChildren: Number(budgets.maxChildren),
    maxLive: Number(budgets.maxLive),
    maxPrompts: Number(budgets.maxPrompts),
    promptsPerMinute: Number(budgets.promptsPerMinute),
  };
  const ready =
    GRANT_LABEL_RE.test(label) &&
    verbs.length > 0 &&
    keys.length <= CONTROL_LIMITS.grantFoldersMax &&
    running.length <= CONTROL_LIMITS.grantNamedMax &&
    BUDGETS.every(
      ([name, , { cap }, min]) =>
        budgets[name] !== '' && Number.isInteger(values[name]) && values[name] >= min && values[name] <= cap,
    );

  async function create(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const answer = await onCreate({
        label,
        verbs: CONTROL_VERBS.filter((verb) => verbs.includes(verb)),
        folders: keys,
        named: running,
        ttlSeconds,
        budgets: values,
        allowUnpromptedChildren: launchUnprompted && unprompted,
      });
      setBearer(answer.bearer);
    } catch (failure) {
      // here nothing was revoked: the server did not find a folder or a session that the form names
      setError(
        failure instanceof ApiError && failure.info.code === 'grant_not_found'
          ? t('control.create.gone')
          : describeControlError(failure instanceof Error ? failure : new Error(), t),
      );
    } finally {
      setBusy(false);
    }
  }

  const check = (key: string, checked: boolean, onChange: () => void, text: React.ReactNode, title?: string) => (
    <label key={key} className="control-switch" title={title}>
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span>{text}</span>
    </label>
  );

  return (
    <ConfirmDialog
      open
      title={t('control.create')}
      cancelLabel={t(bearer === null ? 'workspace.dialog.cancel' : 'common.close')}
      {...(bearer === null ? { confirmLabel: t('control.create.confirm') } : {})}
      confirmDisabled={!ready}
      busy={busy}
      error={error}
      initialFocus={nameRef}
      onConfirm={() => {
        void create();
      }}
      onCancel={onClose}
    >
      {bearer === null ? (
        <>
          <label className="dialog__field">
            <span>{t('control.create.label')}</span>
            <input
              ref={nameRef}
              className="input"
              value={label}
              maxLength={40}
              aria-describedby={hintId}
              onChange={(event) => {
                setLabel(event.target.value);
              }}
            />
          </label>
          <p id={hintId} className="dialog__note">
            {t('control.create.label.hint')}
          </p>
          <fieldset className="control-choices">
            <legend>{t('control.grants.verbs')}</legend>
            {CONTROL_VERBS.map((verb) =>
              check(
                verb,
                verbs.includes(verb),
                () => {
                  setVerbs(toggled(verbs, verb));
                },
                t(`control.verb.${verb}`),
              ),
            )}
          </fieldset>
          <fieldset className="control-choices">
            <legend>{t('control.create.folders')}</legend>
            {offered.map((folder) =>
              check(
                folder.key,
                chosen.includes(folder.key),
                () => {
                  setChosen(toggled(chosen, folder.key));
                },
                <ServerText>{folder.name}</ServerText>,
                folder.path ?? undefined,
              ),
            )}
          </fieldset>
          <fieldset className="control-choices">
            <legend>{t('control.create.named')}</legend>
            {sessions.map((name) =>
              check(
                name,
                named.includes(name),
                () => {
                  setNamed(toggled(named, name));
                },
                name,
              ),
            )}
          </fieldset>
          <label className="dialog__field">
            <span>{t('control.create.ttl')}</span>
            <select
              className="input"
              value={ttlSeconds}
              onChange={(event) => {
                setTtlSeconds(Number(event.target.value));
              }}
            >
              {LIVES.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {format.duration(seconds)}
                </option>
              ))}
            </select>
          </label>
          {BUDGETS.map(([name, key, { cap }, min]) => (
            <label key={name} className="dialog__field">
              <span>{t(key)}</span>
              <input
                type="number"
                className="input"
                min={min}
                max={cap}
                value={budgets[name]}
                onChange={(event) => {
                  setBudgets({ ...budgets, [name]: event.target.value });
                }}
              />
            </label>
          ))}
          {launchUnprompted
            ? check(
                'unprompted',
                unprompted,
                () => {
                  setUnprompted(!unprompted);
                },
                t('control.create.unprompted'),
              )
            : null}
        </>
      ) : (
        <>
          <p className="dialog__note">{t('control.create.once')}</p>
          <code className="control-secret">{bearer}</code>
          <CopyButton text={bearer} label={t('control.create.copy')} />
        </>
      )}
    </ConfirmDialog>
  );
}

/** The dialog over the folders and terminals of the page. The bearer comes from the client directly, never from a mutation. */
export function ConnectedCreateGrantDialog({
  launchUnprompted,
  onClose,
}: Pick<CreateGrantDialogProps, 'launchUnprompted' | 'onClose'>) {
  const { createScriptGrant } = useControlActions();
  const folders = useFolders();
  const terminals = useTerminalState({ eventsOpen: true });
  return (
    <CreateGrantDialog
      folders={folders.data?.folders ?? []}
      sessions={terminals.data?.sessions.map((session) => session.name) ?? []}
      launchUnprompted={launchUnprompted}
      // after a refusal the list is read again, so that a session that ended leaves the form
      onCreate={(body) =>
        createScriptGrant(body).catch((failure: unknown) => {
          void terminals.refetch();
          throw failure;
        })
      }
      onClose={onClose}
    />
  );
}
