// Text that a panel definition carries in both languages (ADR 0124), because Node prints the catalogue and has no message
// catalogue of the web app. The same shape as the title of a layout document, with room for a description.
import { z } from 'zod';

import { safeText } from './safe-text.ts';

export const LOCAL_TEXT_MAX = 400;

const Text = safeText(z.string().min(1).max(LOCAL_TEXT_MAX));
export const LocalTextSchema = z.union([Text, z.strictObject({ en: Text, vi: Text.optional() })]);
export type LocalText = z.infer<typeof LocalTextSchema>;

/** The text of a language: Vietnamese where the text has it, English otherwise. */
export function localize(text: LocalText, locale: string): string {
  if (typeof text === 'string') return text;
  return locale === 'vi' ? (text.vi ?? text.en) : text.en;
}
