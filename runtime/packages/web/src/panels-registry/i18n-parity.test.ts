// LH-05 (ADR 0124): the words of a panel live beside it. The literal-text audit does not read those `i18n.ts` files, so this
// test holds them: the same keys and the same placeholders in both languages, and no empty text. It also proves `useScopedT`.
import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { ENGLISH, I18nContext } from '../i18n/context.ts';
import { messageArguments } from '../i18n/format-message.ts';
import type { Locale } from '../i18n/types.ts';
import { useScopedT } from '../layout-host/scoped-i18n.ts';
import { scopedMsg } from '../test/scoped-msg.ts';

interface Catalogue {
  readonly messages: { readonly en: Record<string, string>; readonly vi: Record<string, string> };
}

const FILES = import.meta.glob<Catalogue>(['./*/i18n.ts', '../layout-host/i18n.ts'], { eager: true });

/** The keys that differ, the empty texts and the keys whose placeholders differ. */
function problems({ en, vi }: Catalogue['messages']): string[] {
  const keys = new Set([...Object.keys(en), ...Object.keys(vi)]);
  return [...keys].flatMap((key) => {
    const [first, second] = [en[key], vi[key]];
    if (first === undefined || second === undefined) return [`${key}: missing in a language`];
    if (first.trim() === '' || second.trim() === '') return [`${key}: empty`];
    const names = (text: string): string => [...messageArguments(text)].map(String).sort().join(' ');
    return names(first) === names(second) ? [] : [`${key}: placeholders differ`];
  });
}

describe('the catalogues of the panels', () => {
  it('reads the template (the test cannot pass by reading nothing)', () => {
    expect(Object.keys(FILES)).toContain('./_template/i18n.ts');
  });

  it.each(Object.entries(FILES))('%s is complete in en and vi', (_path, file) => {
    expect(problems(file.messages)).toEqual([]);
  });

  it('sees a missing key, an empty text and a different placeholder', () => {
    expect(problems({ en: { a: 'x', b: 'y', c: '{n}' }, vi: { a: '', c: '{m}' } })).toEqual([
      'a: empty',
      'b: missing in a language',
      'c: placeholders differ',
    ]);
  });
});

const messages = {
  en: { title: 'Rows', count: '{n, plural, one {# row} other {# rows}}', only: 'Only English' },
  vi: { title: 'Hàng', count: '{n, plural, other {# hàng}}', only: '' },
} as const;

function scopedIn(locale: Locale) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(I18nContext, { value: { ...ENGLISH, locale } }, children);
  return renderHook(() => useScopedT(messages), { wrapper });
}

describe('useScopedT', () => {
  it('answers in the language that is shown, with plural forms', () => {
    const t = scopedIn('en').result.current;
    expect(t('title')).toBe(scopedMsg(messages, 'title'));
    expect(t('count', { n: 1 })).toBe('1 row');
    expect(scopedIn('vi').result.current('title')).toBe(scopedMsg(messages, 'title', undefined, 'vi'));
    expect(scopedIn('vi').result.current('count', { n: 2 })).toBe(scopedMsg(messages, 'count', { n: 2 }, 'vi'));
  });

  it('falls back to English where Vietnamese has no such key', () => {
    const partial = { en: { only: 'Only English' }, vi: {} as Record<'only', string> };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(I18nContext, { value: { ...ENGLISH, locale: 'vi' } }, children);
    const { result } = renderHook(() => useScopedT(partial), { wrapper });
    expect(result.current('only')).toBe('Only English');
  });

  it('keeps the same function between renders', () => {
    const hook = scopedIn('en');
    const first = hook.result.current;
    hook.rerender();
    expect(hook.result.current).toBe(first);
  });

  it('fails at once in tests on a wrong key or a missing argument', () => {
    const t = scopedIn('en').result.current;
    // @ts-expect-error: the key is not of the catalogue
    expect(() => t('nope')).toThrow('nope');
    // @ts-expect-error: the message has a placeholder
    expect(() => t('count')).toThrow('n');
  });

  it('has a test helper that fails on a key that is not there', () => {
    // @ts-expect-error: the key is not of the catalogue
    expect(() => scopedMsg(messages, 'nope')).toThrow('nope');
  });
});
