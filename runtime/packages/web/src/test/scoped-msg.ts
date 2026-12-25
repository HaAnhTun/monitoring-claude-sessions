// `msg` for the catalogue of a panel: `scopedMsg(messages, key, args?, locale = 'en')` is the text a user sees. A missing key
// or argument throws, which fails the test.
import { formatMessage } from '../i18n/format-message.ts';
import type { Locale, MessageValue } from '../i18n/types.ts';
import type { ScopedMessages } from '../layout-host/scoped-i18n.ts';

export function scopedMsg<M extends ScopedMessages>(
  messages: M,
  key: keyof M['en'] & string,
  args?: Readonly<Record<string, MessageValue>>,
  locale: Locale = 'en',
): string {
  const source = messages[locale];
  const text = Object.hasOwn(source, key) ? source[key] : undefined;
  if (text === undefined) throw new Error(`Unknown message key: ${key}`);
  return formatMessage(text, args, locale);
}
