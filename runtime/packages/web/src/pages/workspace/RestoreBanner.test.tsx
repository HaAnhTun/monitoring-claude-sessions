import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import type { RestoreBannerModel } from '../../lib/restore-view.ts';
import { msg } from '../../test/msg.ts';
import { renderWithIntl } from '../../test/render.tsx';
import { RestoreBanner } from './RestoreBanner.tsx';

const offer: RestoreBannerModel = { kind: 'offer', count: 2, reason: 'unclean', restorable: 2 };

function renderBanner(banner: RestoreBannerModel | null, locale: 'en' | 'vi' = 'en') {
  const actions = {
    restoreAll: vi.fn<() => void>(),
    stopRun: vi.fn<() => void>(),
    retryFailed: vi.fn<() => void>(),
    dismissBanner: vi.fn<() => void>(),
  };
  const rendered = renderWithIntl(<RestoreBanner banner={banner} actions={actions} />, { locale });
  return { ...rendered, actions };
}

describe('RestoreBanner', () => {
  it('draws nothing while there is nothing to offer', () => {
    const { container } = renderBanner(null);
    expect(container).toBeEmptyDOMElement();
  });

  it.each(['en', 'vi'] as const)('offers the restore with the count, the reason and the note (%s)', async (locale) => {
    const { actions } = renderBanner(offer, locale);
    const banner = screen.getByRole('status', { name: msg('workspace.restore.title', { count: 2 }, locale) });
    expect(banner).toHaveTextContent(msg('workspace.restore.reason.unclean', undefined, locale));
    expect(banner).toHaveTextContent(msg('workspace.restore.note', undefined, locale));
    await userEvent.click(screen.getByRole('button', { name: msg('workspace.restore.all', undefined, locale) }));
    await userEvent.click(screen.getByRole('button', { name: msg('workspace.restore.dismiss', undefined, locale) }));
    expect(actions.restoreAll).toHaveBeenCalledTimes(1);
    expect(actions.dismissBanner).toHaveBeenCalledTimes(1);
  });

  it.each(['stop', 'restart', 'upgrade', 'signal', 'unclean'] as const)('names the reason %s in words', (reason) => {
    renderBanner({ ...offer, reason });
    expect(screen.getByText(msg(`workspace.restore.reason.${reason}`))).toBeInTheDocument();
  });

  it('keeps "Restore all" focusable and says why when nothing can be restored', async () => {
    const { actions } = renderBanner({ ...offer, restorable: 0 });
    const all = screen.getByRole('button', { name: msg('workspace.restore.all') });
    expect(all).toHaveAttribute('aria-disabled', 'true');
    expect(all).toBeEnabled();
    expect(all).toHaveAccessibleDescription(msg('workspace.restore.noneRestorable'));
    await userEvent.click(all);
    expect(actions.restoreAll).not.toHaveBeenCalled();
  });

  it('shows the progress of a run and stops it', async () => {
    const { actions } = renderBanner({ kind: 'running', done: 1, total: 3 });
    expect(screen.getByRole('status')).toHaveTextContent(msg('workspace.restore.progress', { done: 1, total: 3 }));
    await userEvent.click(screen.getByRole('button', { name: msg('workspace.restore.stop') }));
    expect(actions.stopRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: msg('workspace.restore.all') })).toBeNull();
  });

  it('says how many failed, that the limit stopped the run, and offers a retry', async () => {
    const { actions } = renderBanner({ kind: 'finished', failed: ['r_000000000001'], limit: true });
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(msg('workspace.restore.failedSummary', { count: 1 }));
    expect(banner).toHaveTextContent(msg('workspace.restore.limitStopped'));
    await userEvent.click(screen.getByRole('button', { name: msg('workspace.restore.retryFailed') }));
    await userEvent.click(screen.getByRole('button', { name: msg('workspace.restore.dismiss') }));
    expect(actions.retryFailed).toHaveBeenCalledTimes(1);
    expect(actions.dismissBanner).toHaveBeenCalledTimes(1);
  });

  it('keeps the focus on its first button from the offer through the run to the failures', () => {
    const actions = { restoreAll: vi.fn(), stopRun: vi.fn(), retryFailed: vi.fn(), dismissBanner: vi.fn() };
    const { rerender } = renderWithIntl(<RestoreBanner banner={offer} actions={actions} />);
    const first = screen.getByRole('button', { name: msg('workspace.restore.all') });
    first.focus();
    rerender(<RestoreBanner banner={{ kind: 'running', done: 0, total: 2 }} actions={actions} />);
    expect(screen.getByRole('button', { name: msg('workspace.restore.stop') })).toHaveFocus();
    rerender(
      <RestoreBanner banner={{ kind: 'finished', failed: ['r_000000000001'], limit: false }} actions={actions} />,
    );
    expect(screen.getByRole('button', { name: msg('workspace.restore.retryFailed') })).toHaveFocus();
    expect(screen.queryByText(msg('workspace.restore.limitStopped'))).toBeNull();
  });

  it.each(['en', 'vi'] as const)('has no accessibility violation in any state (%s)', async (locale) => {
    const states: RestoreBannerModel[] = [
      offer,
      { ...offer, restorable: 0 },
      { kind: 'running', done: 1, total: 2 },
      { kind: 'finished', failed: ['r_000000000001'], limit: true },
    ];
    for (const banner of states) {
      const { container, unmount } = renderBanner(banner, locale);
      const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
      expect(result.violations).toEqual([]);
      unmount();
    }
  });
});
