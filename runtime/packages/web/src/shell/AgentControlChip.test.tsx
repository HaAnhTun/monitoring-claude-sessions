import type { ControlView } from '@mcs/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { enMessages } from '../i18n/messages/en.ts';
import { viMessages } from '../i18n/messages/vi.ts';
import { createCatalogues, createT } from '../i18n/translate.ts';
import { makeControlView, makeGrant } from '../test/fixtures/index.ts';
import { renderWithIntl } from '../test/render.tsx';
import { AgentControlChip } from './AgentControlChip.tsx';

// the Vietnamese words are read from their catalogue; a test holds no Vietnamese text of its own
const tVi = createT('vi', createCatalogues({ initial: { en: enMessages, vi: viMessages } }));

const STATES: readonly { view: ControlView; en: string; vi: string }[] = [
  { view: makeControlView(), en: 'Agent control: Off', vi: viMessages['control.chip.off'] },
  { view: makeControlView({ mode: 'on' }), en: 'Agent control: On', vi: viMessages['control.chip.on'] },
  {
    view: makeControlView({ mode: 'on', grants: [makeGrant(1)] }),
    en: 'Agent control: On, 1 grant',
    vi: tVi('control.chip.onGrants', { count: 1 }),
  },
  {
    view: makeControlView({ mode: 'on', grants: [makeGrant(1), makeGrant(2)] }),
    en: 'Agent control: On, 2 grants',
    vi: tVi('control.chip.onGrants', { count: 2 }),
  },
  {
    view: makeControlView({ mode: 'paused', pausedReason: 'human' }),
    en: 'Agent control: Paused',
    vi: viMessages['control.chip.paused'],
  },
];

describe('AgentControlChip', () => {
  it.each(['en', 'vi'] as const)('TC-UI-73 says each state in words (%s), with no axe violation', async (locale) => {
    for (const state of STATES) {
      const { unmount, container } = renderWithIntl(<AgentControlChip view={state.view} onOpen={vi.fn()} />, {
        locale,
      });
      const button = screen.getByRole('button', { name: state[locale] });
      expect(button.textContent).toBe(state[locale]);
      expect(state.vi).not.toBe(state.en);
      expect(button.getAttribute('aria-haspopup')).toBe('dialog');
      expect(button.getAttribute('data-mode')).toBe(state.view.mode);
      const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
      expect(result.violations).toEqual([]);
      unmount();
    }
  });

  it('TC-UI-73 opens the drawer when it is pressed', async () => {
    const onOpen = vi.fn();
    renderWithIntl(<AgentControlChip view={makeControlView()} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
