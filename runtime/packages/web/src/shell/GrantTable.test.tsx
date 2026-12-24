import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { grantRows } from '../lib/control-view.ts';
import { MQ_SHEET } from '../state/use-media-query.ts';
import { makeControlView, makeGrant } from '../test/fixtures/index.ts';
import { msg } from '../test/msg.ts';
import { renderWithIntl } from '../test/render.tsx';
import { GrantTable } from './GrantTable.tsx';

const ROWS = grantRows(
  makeControlView({
    mode: 'on',
    grants: [
      makeGrant(1, { verbs: ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'] }),
      makeGrant(2, { verbs: ['observe'], lastUsedAt: null }),
    ],
  }),
);

describe('GrantTable', () => {
  it.each(['en', 'vi'] as const)(
    'TC-UI-74a lists each grant with who holds it, what it may do and what it has used (%s)',
    async (locale) => {
      const onRevoke = vi.fn();
      const { container } = renderWithIntl(<GrantTable rows={ROWS} busy={false} onRevoke={onRevoke} />, { locale });
      const table = screen.getByRole('table');
      const rows = within(table).getAllByRole('row');
      expect(rows).toHaveLength(3);
      const first = within(rows[1]!);
      expect(first.getByText('fixture-grant-1')).toBeTruthy();
      expect(first.getByText(msg('control.grants.holder.script', undefined, locale))).toBeTruthy();
      for (const verb of ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'] as const) {
        expect(rows[1]?.textContent).toContain(msg(`control.verb.${verb}`, undefined, locale));
      }
      const meters = first.getAllByRole('meter');
      expect(meters.map((meter) => meter.getAttribute('aria-valuetext'))).toEqual([
        msg('control.grants.used', { used: 3, max: 50 }, locale),
        msg('control.grants.used', { used: 1, max: 3 }, locale),
      ]);
      const revoke = screen.getByRole('button', {
        name: msg('control.grants.revoke.name', { label: 'fixture-grant-2' }, locale),
      });
      await userEvent.click(revoke);
      expect(onRevoke).toHaveBeenCalledExactlyOnceWith(makeGrant(2).id);
      const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
      expect(result.violations).toEqual([]);
    },
  );

  it('TC-UI-74a draws each grant as a card in a narrow window, with Revoke beside its name', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === MQ_SHEET,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const onRevoke = vi.fn();
    renderWithIntl(<GrantTable rows={ROWS} busy={false} onRevoke={onRevoke} />);
    expect(screen.queryByRole('table')).toBeNull();
    const cards = within(screen.getByRole('list', { name: msg('control.grants.heading') })).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain(msg('control.grants.expires'));
    expect(within(cards[0]!).getAllByRole('meter')).toHaveLength(2);
    await userEvent.click(within(cards[0]!).getByRole('button'));
    expect(onRevoke).toHaveBeenCalledExactlyOnceWith(makeGrant(1).id);
    vi.unstubAllGlobals();
  });

  it('TC-UI-74a holds the revoke buttons while a request runs', () => {
    renderWithIntl(<GrantTable rows={ROWS} busy onRevoke={vi.fn()} />);
    for (const button of screen.getAllByRole('button')) expect(button).toHaveProperty('disabled', true);
  });

  it('TC-UI-74a says that there is no grant', () => {
    renderWithIntl(<GrantTable rows={[]} busy={false} onRevoke={vi.fn()} />);
    expect(screen.getByText(msg('control.grants.empty'))).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
