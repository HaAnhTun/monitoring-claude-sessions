// The notice after an apply (ADR 0127): for `UNDO_NOTICE_MS`, one button that undoes it. The undo names the hash the apply
// produced, so it never takes back a newer change: the server refuses it then and nothing is undone. The keyboard path that
// outlives the notice is "Undo last change" of the layout menu. It does not take the focus.
import { useEffect, useEffectEvent } from 'react';

import { Button } from '../components/Button.tsx';
import { ApiError } from '../data/api-errors.ts';
import { useLayoutMutations } from '../data/hooks/useLayoutMutations.ts';
import { useT } from '../i18n/context.ts';
import { UNDO_NOTICE_MS } from './constants.ts';
import { describeLayoutError } from './describe-layout-error.ts';
import { messages } from './i18n.ts';
import { useScopedT } from './scoped-i18n.ts';

export interface UndoNoticeProps {
  /** Of the layout that the apply produced. */
  readonly hash: string;
  readonly onDone: () => void;
}

export function UndoNotice({ hash, onDone }: UndoNoticeProps) {
  const t = useScopedT(messages);
  const tShared = useT();
  const { undo } = useLayoutMutations();
  const { error, isPending } = undo;
  const expire = useEffectEvent(onDone);
  // a refusal starts the time again, so there is time to read it
  useEffect(() => {
    const timer = setTimeout(() => {
      expire();
    }, UNDO_NOTICE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [hash, error]);

  const stale = error instanceof ApiError && error.info.code === 'layout_stale';
  let text = t('undo.applied');
  if (stale) text = t('undo.stale');
  else if (error !== null) text = describeLayoutError(error, t, tShared);
  return (
    <div className="lhost-notice" role="status" aria-label={t('undo.region')}>
      <p>{text}</p>
      {stale ? null : (
        <Button
          loading={isPending}
          onClick={() => {
            undo.mutate({ baseHash: hash }, { onSuccess: onDone });
          }}
        >
          {t('undo.button')}
        </Button>
      )}
    </div>
  );
}
