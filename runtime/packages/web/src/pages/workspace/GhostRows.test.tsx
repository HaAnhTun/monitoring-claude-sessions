import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { ApiError, describeApiError, describeFailure } from '../../data/api-errors.ts';
import { enMessages } from '../../i18n/messages/en.ts';
import { viMessages } from '../../i18n/messages/vi.ts';
import { createCatalogues, createT } from '../../i18n/translate.ts';
import type { GhostRow, GhostState } from '../../lib/restore-view.ts';
import { restorableEntryFixture } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { renderWithIntl } from '../../test/render.tsx';
import { GhostRows } from './GhostRows.tsx';
import { useRovingFocus } from './useRovingFocus.ts';

function row(n: number, state: GhostState, overrides: Partial<GhostRow> = {}): GhostRow {
  return { entry: restorableEntryFixture(n), title: null, activeAt: null, state, ...overrides };
}

const catalogues = createCatalogues({ initial: { en: enMessages, vi: viMessages } });

const failure = new ApiError(describeFailure('http', 429, 'FIXTURE limit', 0), {
  kind: 'http',
  status: 429,
  code: 'terminal_limit',
  endpoint: 'terminalResume',
  requestId: null,
});

function makeActions() {
  return {
    restoreOne: vi.fn<(id: string) => void>(),
    forget: vi.fn<(ids: readonly string[]) => void>(),
    resumeCopy: vi.fn<(sessionId: string) => void>(),
  };
}

function Harness({ rows, actions }: { rows: readonly GhostRow[]; actions: ReturnType<typeof makeActions> }) {
  const { containerRef } = useRovingFocus<HTMLDivElement>();
  return (
    <div ref={containerRef}>
      <GhostRows rows={rows} actions={actions} />
    </div>
  );
}

function renderRows(rows: readonly GhostRow[], locale: 'en' | 'vi' = 'en') {
  const actions = makeActions();
  const rendered = renderWithIntl(<Harness rows={rows} actions={actions} />, { locale });
  return { ...rendered, actions };
}

const named = (verb: string): string => [verb, 'app-1'].join(' ');
const restoreName = (locale: 'en' | 'vi' = 'en'): string =>
  named(msg('workspace.restore.row.restore', undefined, locale));
const forgetName = (locale: 'en' | 'vi' = 'en'): string =>
  named(msg('workspace.restore.row.forget', undefined, locale));

describe('GhostRows', () => {
  it('draws nothing without a row', () => {
    renderRows([]);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it.each(['en', 'vi'] as const)('shows a restorable row and acts on it (%s)', async (locale) => {
    const { actions } = renderRows([row(1, { kind: 'restorable' })], locale);
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('app-1');
    expect(item).toHaveTextContent(msg('workspace.restore.row.notRunning', undefined, locale));
    await userEvent.click(screen.getByRole('button', { name: restoreName(locale) }));
    await userEvent.click(screen.getByRole('button', { name: forgetName(locale) }));
    expect(actions.restoreOne).toHaveBeenCalledWith('r_000000000001');
    expect(actions.forget).toHaveBeenCalledWith(['r_000000000001']);
  });

  it('shows the title and the last activity of the monitor, else when the list saw it last', () => {
    const activeAt = '2026-10-12T11:59:00.000Z';
    renderRows([
      row(1, { kind: 'restorable' }, { title: 'FIXTURE fix rounding', activeAt }),
      row(2, { kind: 'restorable' }),
    ]);
    const [known, unknown] = screen.getAllByRole('listitem');
    expect(known).toHaveTextContent('FIXTURE fix rounding');
    expect(known).not.toHaveTextContent(msg('workspace.restore.row.notRunning'));
    expect(known?.textContent).toContain(msg('workspace.restore.row.lastActive', { time: '' }).trim());
    expect(unknown?.textContent).toContain(msg('workspace.restore.row.lastSeen', { time: '' }).trim());
  });

  it('says that a row of this run ended unexpectedly', () => {
    renderRows([row(1, { kind: 'restorable' }, { entry: restorableEntryFixture(1, { origin: 'ended' }) })]);
    expect(screen.getByRole('listitem')).toHaveTextContent(msg('workspace.restore.row.endedUnexpectedly'));
  });

  it('keeps the button of a checking row focusable and does nothing with it', async () => {
    const { actions } = renderRows([row(1, { kind: 'checking' })]);
    const button = screen.getByRole('button', { name: restoreName() });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toBeEnabled();
    expect(button).toHaveAccessibleDescription(msg('workspace.restore.row.checking'));
    await userEvent.click(button);
    expect(actions.restoreOne).not.toHaveBeenCalled();
  });

  it.each(['transcript_gone', 'folder_missing', 'folder_unknown', 'live_elsewhere'] as const)(
    'says why a blocked row cannot come back and reads it with the button (%s)',
    async (reason) => {
      const { actions } = renderRows([row(1, { kind: 'blocked', reason, copy: false })]);
      const button = screen.getByRole('button', { name: restoreName() });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(msg(`workspace.resume.reason.${reason}`));
      button.focus();
      await userEvent.keyboard('{Enter}');
      expect(button).toHaveFocus();
      expect(actions.restoreOne).not.toHaveBeenCalled();
    },
  );

  it('offers a copy of a session that is open elsewhere, through the resume dialog', async () => {
    const { actions } = renderRows([row(1, { kind: 'blocked', reason: 'live_elsewhere', copy: true })]);
    await userEvent.click(screen.getByRole('button', { name: named(msg('workspace.dialog.resume.fork')) }));
    expect(actions.resumeCopy).toHaveBeenCalledWith(restorableEntryFixture(1).sessionId);
    expect(actions.restoreOne).not.toHaveBeenCalled();
  });

  it.each([
    ['queued', 'workspace.restore.row.waiting'],
    ['starting', 'workspace.session.starting'],
  ] as const)('a %s row says so and has no button', (kind, key) => {
    renderRows([row(1, { kind })]);
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent(msg(key));
    expect(within(item).queryByRole('button')).toBeNull();
  });

  it.each(['en', 'vi'] as const)('a failed row says why from the catalogue and offers a retry (%s)', async (locale) => {
    const { actions } = renderRows([row(1, { kind: 'failed', error: failure })], locale);
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent(describeApiError(failure, createT(locale, catalogues)) ?? '');
    expect(item).not.toHaveTextContent('FIXTURE limit');
    const retry = screen.getByRole('button', { name: named(msg('common.retry', undefined, locale)) });
    expect(retry).toHaveAccessibleDescription(/\S/u);
    await userEvent.click(retry);
    expect(actions.restoreOne).toHaveBeenCalledWith('r_000000000001');
  });

  it('moves over every button of the rows with the arrow keys and one tab stop', async () => {
    renderRows([row(1, { kind: 'restorable' }), row(2, { kind: 'checking' })]);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('data-nav-id'))).toEqual([
      'restore:r_000000000001',
      'forget:r_000000000001',
      'restore:r_000000000002',
      'forget:r_000000000002',
    ]);
    expect(buttons.filter((button) => button.getAttribute('tabindex') === '0')).toHaveLength(1);
    buttons[0]?.focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(buttons[2]).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(buttons[3]).toHaveFocus();
  });

  it('draws a title and a name that look like markup as text', () => {
    const markup = '<img src=x onerror=alert(1)>';
    const { container } = renderRows([
      row(1, { kind: 'restorable' }, { title: markup, entry: restorableEntryFixture(1, { name: '<b>x</b>' }) }),
    ]);
    expect(screen.getByText(markup)).toBeInTheDocument();
    expect(screen.getByText('<b>x</b>')).toBeInTheDocument();
    expect(container.querySelector('img, b')).toBeNull();
  });

  it.each(['en', 'vi'] as const)('has no accessibility violation in any row state (%s)', async (locale) => {
    const { container } = renderRows(
      [
        row(1, { kind: 'restorable' }, { title: 'FIXTURE title' }),
        row(2, { kind: 'checking' }),
        row(3, { kind: 'blocked', reason: 'folder_missing', copy: false }),
        row(4, { kind: 'blocked', reason: 'live_elsewhere', copy: true }),
        row(5, { kind: 'queued' }),
        row(6, { kind: 'starting' }),
        row(7, { kind: 'failed', error: failure }),
      ],
      locale,
    );
    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations).toEqual([]);
  });
});
