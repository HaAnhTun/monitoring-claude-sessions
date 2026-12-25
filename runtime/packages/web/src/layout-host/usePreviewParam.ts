// `?preview=<pid>` of the Workspace page (ADR 0127). Only a text of the shape of an id is read; it is never put into a path as it
// is (`pathFor` checks and encodes it). Entering adds a history entry, so Back leaves the preview; leaving replaces it.
import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

import { PREVIEW_PARAM } from './constants.ts';

const PID_SHAPE = /^[A-Za-z0-9_-]{6,64}$/u;

export function previewPidOf(value: string | null): string | null {
  return value !== null && PID_SHAPE.test(value) ? value : null;
}

export interface PreviewParam {
  readonly pid: string | null;
  readonly enter: (pid: string) => void;
  readonly exit: () => void;
}

export function usePreviewParam(): PreviewParam {
  const [params, setParams] = useSearchParams();
  const enter = useCallback(
    (pid: string) => {
      setParams((last) => {
        const next = new URLSearchParams(last);
        next.set(PREVIEW_PARAM, pid);
        return next;
      });
    },
    [setParams],
  );
  const exit = useCallback(() => {
    setParams(
      (last) => {
        const next = new URLSearchParams(last);
        next.delete(PREVIEW_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [setParams]);
  return { pid: previewPidOf(params.get(PREVIEW_PARAM)), enter, exit };
}
