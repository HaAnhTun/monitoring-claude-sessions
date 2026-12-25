// The text of one panel or of the host (ADR 0124): a catalogue beside the component instead of the two shared ones, so a new
// panel edits no shared file. The formats, the fallback (the language, English, the key) and the strictness are those of
// `i18n/translate.ts`.
import { useMemo } from 'react';

import { useI18n } from '../i18n/context.ts';
import { createCatalogues, translateKey } from '../i18n/translate.ts';
import type { Locale, MessageValue, PlaceholderNames, PluralArgNames } from '../i18n/types.ts';

export interface ScopedMessages<Key extends string = string> {
  readonly en: Readonly<Record<Key, string>>;
  readonly vi: Readonly<Record<Key, string>>;
}

/** The rest parameters of `t(key, ...)`: the arguments are required exactly when the text has placeholders. */
export type ScopedArgs<Text extends string> = [PlaceholderNames<Text>] extends [never]
  ? [args?: undefined]
  : [
      args: {
        readonly [Name in PlaceholderNames<Text>]: Name extends PluralArgNames<Text> ? number : MessageValue;
      },
    ];

export type ScopedT<M extends ScopedMessages> = <Key extends keyof M['en'] & string>(
  key: Key,
  ...args: ScopedArgs<Extract<M['en'][Key], string>>
) => string;

function scopedT<M extends ScopedMessages>(messages: M, locale: Locale): ScopedT<M> {
  const catalogues = createCatalogues({ initial: { en: messages.en, vi: messages.vi } });
  return (key: string, ...args: readonly unknown[]) => translateKey(catalogues, locale, key, args[0]);
}

/** `t` over a catalogue of `{ en, vi }`, in the language that is shown. */
export function useScopedT<M extends ScopedMessages>(messages: M): ScopedT<M> {
  const { locale } = useI18n();
  return useMemo(() => scopedT(messages, locale), [messages, locale]);
}
