// Turns a text into the bytes that are typed into a terminal, or says why it must not be typed (ADR 0117). Pure. The rules
// keep the text text: it cannot hold a keystroke (no ESC, so no end of the paste; no CR; no other control character), it
// cannot start a mode of the input box (`!` runs a shell command without asking, spike B) and it cannot turn the CR that
// submits it into a line break.
import { CONTROL_LIMITS } from '@mcs/shared';

import type { PasteMode } from '../terminal/types.ts';
import type { PromptProfile } from './prompt-profile.ts';

export type PromptIssue =
  | 'empty'
  | 'too_large'
  | 'control_character'
  | 'invalid_encoding'
  | 'leading_mode'
  | 'multiline_unsupported'
  | 'trailing_backslash';

export type PromptEncoding =
  | {
      readonly ok: true;
      /** The text with every line break as LF: what the program receives. */
      readonly text: string;
      readonly lineCount: number;
      /** What goes to the terminal, without the CR that submits it. */
      readonly bytes: Buffer;
      readonly mode: 'paste' | 'typed';
    }
  | { readonly ok: false; readonly issue: PromptIssue };

const PASTE_START = '\u001b[200~';
const PASTE_END = '\u001b[201~';

/** C0 but LF and TAB, DEL, C1, the two Unicode line separators and every bidi control. */
// eslint-disable-next-line no-control-regex -- the control characters are exactly what is refused
const FORBIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\p{Bidi_Control}]/u;
/** What a person does not see at the start of a text: blanks and invisible format characters. */
const UNSEEN_START = /^[\s\p{Default_Ignorable_Code_Point}\p{Cf}]+/u;

const refused = (issue: PromptIssue): PromptEncoding => ({ ok: false, issue });

export function encodePrompt(
  input: string,
  o: { readonly pasteMode: PasteMode; readonly profile: PromptProfile },
): PromptEncoding {
  if (!input.isWellFormed()) return refused('invalid_encoding');
  const text = input.replace(/\r\n?/g, '\n');
  if (text.trim() === '') return refused('empty');
  if (Buffer.byteLength(text, 'utf8') > CONTROL_LIMITS.promptMaxBytes) return refused('too_large');

  const mode = o.pasteMode === 'on' && o.profile.pasteMode === 'bracketed' ? 'paste' : 'typed';
  // A typed TAB is a key (completion), not a character.
  if (FORBIDDEN.test(text) || (mode === 'typed' && text.includes('\t'))) return refused('control_character');
  const visible = text.replace(UNSEEN_START, '');
  if (o.profile.leadingModeChars.some((char) => visible.startsWith(char))) return refused('leading_mode');
  const lineCount = text.split('\n').length;
  if (mode === 'typed' && lineCount > 1) return refused('multiline_unsupported');
  // The CR that follows a backslash adds a line and submits nothing (spike C, typed; a paste was not measured).
  if (text.endsWith('\\')) return refused('trailing_backslash');

  const wire = mode === 'paste' ? `${PASTE_START}${text}${PASTE_END}` : text;
  return { ok: true, text, lineCount, bytes: Buffer.from(wire, 'utf8'), mode };
}
