// What a refused write of the layout says (ADR 0127). The codes of the layout routes drive our own words; no text of the server
// is shown. Every other failure, such as a lost session or network, reads as it does elsewhere in the app.
import type { ErrorCode } from '@mcs/shared';

import { ApiError, describeApiError } from '../data/api-errors.ts';
import type { TFunction } from '../i18n/types.ts';
import type { messages } from './i18n.ts';
import type { ScopedT } from './scoped-i18n.ts';

const WORDS = {
  layout_stale: 'error.stale',
  layout_invalid: 'error.invalid',
  layout_not_found: 'error.notFound',
  layout_disabled: 'error.disabled',
  layout_busy: 'error.busy',
  proposal_stale: 'proposal.stale',
  proposal_not_found: 'error.proposalGone',
} as const satisfies Partial<Record<ErrorCode, keyof (typeof messages)['en']>>;

const isLayoutCode = (code: ErrorCode): code is keyof typeof WORDS => Object.hasOwn(WORDS, code);

export function describeLayoutError(error: Error, t: ScopedT<typeof messages>, tShared: TFunction): string {
  const code = error instanceof ApiError ? error.info.code : null;
  if (code !== null && isLayoutCode(code)) return t(WORDS[code]);
  return describeApiError(error, tShared) ?? error.name;
}
