import { describe, expect, it } from 'vitest';

import { encodePrompt, type PromptIssue } from './prompt-encoder.ts';
import { VERIFIED_PROMPT_PROFILE } from './prompt-profile.ts';

const ESC = '\u001b';
const START = `${ESC}[200~`;
const END = `${ESC}[201~`;
const profile = VERIFIED_PROMPT_PROFILE;

const paste = (text: string) => encodePrompt(text, { pasteMode: 'on', profile });
const typed = (text: string) => encodePrompt(text, { pasteMode: 'unknown', profile });
const issueOf = (result: ReturnType<typeof encodePrompt>): PromptIssue | null => (result.ok ? null : result.issue);

describe('TC-CTL-11 encodePrompt: delivery', () => {
  it('wraps the text in bracketed paste markers when the application asked for it', () => {
    const result = paste('fix the test');
    expect(result).toEqual({
      ok: true,
      text: 'fix the test',
      lineCount: 1,
      bytes: Buffer.from(`${START}fix the test${END}`, 'utf8'),
      mode: 'paste',
    });
  });

  it('types the plain text when paste mode is off or unknown, or the profile says so', () => {
    for (const result of [
      typed('hello'),
      encodePrompt('hello', { pasteMode: 'off', profile }),
      encodePrompt('hello', { pasteMode: 'on', profile: { ...profile, pasteMode: 'typed' } }),
    ]) {
      expect(result).toMatchObject({ ok: true, mode: 'typed', bytes: Buffer.from('hello', 'utf8') });
    }
  });

  it('keeps several lines and tabs in a paste, with every line break as LF', () => {
    const result = paste('one\r\ntwo\rthree\n\tfour');
    expect(result).toMatchObject({ ok: true, text: 'one\ntwo\nthree\n\tfour', lineCount: 4, mode: 'paste' });
  });

  it('passes Vietnamese text and emoji through unchanged', () => {
    const text = 'S\u1eeda l\u1ed7i \ud83d\ude00';
    expect(paste(text)).toMatchObject({ ok: true, text, bytes: Buffer.from(`${START}${text}${END}`, 'utf8') });
  });

  it('does not allow several lines or a tab to be typed', () => {
    expect(issueOf(typed('one\ntwo'))).toBe('multiline_unsupported');
    expect(issueOf(typed('one\r'))).toBe('multiline_unsupported');
    expect(issueOf(typed('a\tb'))).toBe('control_character');
  });
});

describe('TC-CTL-11 encodePrompt: refusals', () => {
  it('refuses a string that is not well formed Unicode', () => {
    expect(issueOf(paste('a\ud800b'))).toBe('invalid_encoding');
    expect(issueOf(paste('\udc00'))).toBe('invalid_encoding');
  });

  it('refuses empty text', () => {
    for (const text of ['', ' ', '\r\n\n', '  \t ']) expect(issueOf(paste(text)), JSON.stringify(text)).toBe('empty');
  });

  it('caps the text at 16384 UTF-8 bytes after the line breaks are normalised', () => {
    expect(paste('a'.repeat(16_384)).ok).toBe(true);
    expect(issueOf(paste('a'.repeat(16_385)))).toBe('too_large');
    expect(paste('\u00e9'.repeat(8192)).ok).toBe(true);
    expect(issueOf(paste('\u00e9'.repeat(8193)))).toBe('too_large');
    expect(paste(`${'a\r\n'.repeat(8191)}ab`).ok).toBe(true);
  });

  it.each([
    ['NUL', '\u0000'],
    ['backspace', '\b'],
    ['vertical tab', '\v'],
    ['form feed', '\f'],
    ['ESC', ESC],
    ['end of the paste', END],
    ['unit separator', '\u001f'],
    ['DEL', '\u007f'],
    ['C1 first', '\u0080'],
    ['8-bit CSI', '\u009b'],
    ['C1 last', '\u009f'],
    ['line separator', '\u2028'],
    ['paragraph separator', '\u2029'],
    ['left-to-right embedding', '\u202a'],
    ['right-to-left override', '\u202e'],
    ['left-to-right isolate', '\u2066'],
    ['pop isolate', '\u2069'],
    ['left-to-right mark', '\u200e'],
    ['right-to-left mark', '\u200f'],
    ['Arabic letter mark', '\u061c'],
  ])('refuses %s anywhere in the text', (_name, bad) => {
    expect(issueOf(paste(`a${bad}b`))).toBe('control_character');
    expect(issueOf(typed(`a${bad}b`))).toBe('control_character');
    expect(issueOf(paste(`text${bad}`))).toBe('control_character');
  });

  it('refuses a backslash as the last character: the CR after it would only add a line (spike C)', () => {
    for (const text of ['\\', 'a \\', 'D:\\work\\', 'two of them \\\\', '\n\\']) {
      expect(issueOf(paste(text)), text).toBe('trailing_backslash');
    }
    expect(issueOf(typed('D:\\work\\'))).toBe('trailing_backslash');
  });

  it('allows a backslash that is not the last character', () => {
    for (const text of ['D:\\work\\proj', 'a\\n', '\\.', 'D:\\work\\ ', 'a\\\r\n']) {
      expect(paste(text).ok, JSON.stringify(text)).toBe(true);
    }
  });

  it('refuses the first characters that change what the input box does (spike B)', () => {
    for (const text of ['!rm -rf x', '/clear', '# remember', '& background', '!', '/']) {
      expect(issueOf(paste(text)), text).toBe('leading_mode');
      expect(issueOf(typed(text)), text).toBe('leading_mode');
    }
  });

  it('does not let blanks or invisible characters hide the first character', () => {
    for (const prefix of [
      ' ',
      '   ',
      '\t',
      '\n',
      '\n\n  ',
      '\u00a0',
      '\u3000',
      '\ufeff',
      '\u200b',
      '\u2060',
      '\u00ad',
    ]) {
      expect(issueOf(paste(`${prefix}!ls`)), JSON.stringify(prefix)).toBe('leading_mode');
      expect(issueOf(paste(`${prefix}/clear`)), JSON.stringify(prefix)).toBe('leading_mode');
    }
  });

  it('allows those characters anywhere else, also at the start of a later line of a paste', () => {
    for (const text of ['say ! and /', 'a\n!ls', 'x # y', '(& z)', '? what', '@file', '- /etc']) {
      expect(paste(text).ok, JSON.stringify(text)).toBe(true);
    }
  });

  it('uses the list of the profile', () => {
    const none = { ...profile, leadingModeChars: [] };
    expect(encodePrompt('!ls', { pasteMode: 'on', profile: none }).ok).toBe(true);
    const at = { ...profile, leadingModeChars: ['@'] };
    expect(issueOf(encodePrompt('@x', { pasteMode: 'on', profile: at }))).toBe('leading_mode');
  });

  it('reports the first failure in a fixed order', () => {
    expect(issueOf(paste(`\ud800${ESC}`))).toBe('invalid_encoding');
    expect(issueOf(paste(`${ESC}${'a'.repeat(20_000)}`))).toBe('too_large');
    expect(issueOf(paste(`!${ESC}`))).toBe('control_character');
    expect(issueOf(typed('!a\nb'))).toBe('leading_mode');
    expect(issueOf(typed('a\nb\\'))).toBe('multiline_unsupported');
  });
});
