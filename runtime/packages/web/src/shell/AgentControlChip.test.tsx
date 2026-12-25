import type { ControlView } from '@mcs/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { makeControlView, makeGrant } from '../test/fixtures/index.ts';
import { msg } from '../test/msg.ts';
import { renderWithIntl } from '../test/render.tsx';
import { AgentControlChip } from './AgentControlChip.tsx';

// English is pinned here; the Vietnamese words come from the catalogue (only `vi.ts` may hold Vietnamese letters).
const STATES: readonly { view: ControlView; en: string; vi: string }[] = [
  { view: makeControlView(), en: 'Agent control: Off', vi: msg('control.chip.off', undefined, 'vi') },
  { view: makeControlView({ mode: 'on' }), en: 'Agent control: On', vi: msg('control.chip.on', undefined, 'vi') },
  {
    view: makeControlView({ mode: 'on', grants: [makeGrant(1)] }),
    en: 'Agent control: On, 1 grant',
    vi: msg('control.chip.onGrants', { count: 1 }, 'vi'),
  },
  {
    view: makeControlView({ mode: 'on', grants: [makeGrant(1), makeGrant(2)] }),
    en: 'Agent control: On, 2 grants',
    vi: msg('control.chip.onGrants', { count: 2 }, 'vi'),
  },
  {
    view: makeControlView({ mode: 'paused', pausedReason: 'human' }),
    en: 'Agent control: Paused',
    vi: msg('control.chip.paused', undefined, 'vi'),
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
      expect(button.getAttribute('aria-haspopup')).toBe('dialog');
      expect(button.getAttribute('data-mode')).toBe(state.view.mode);
      const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
      expect(result.violations).toEqual([]);
      unmount();
    }
  });

  it('TC-UI-73 words every state differently in Vietnamese, with the number of grants', () => {
    for (const state of STATES) expect(state.vi).not.toBe(state.en);
    expect(new Set(STATES.map((state) => state.vi)).size).toBe(STATES.length);
    expect(STATES[2]?.vi).toContain('1');
    expect(STATES[3]?.vi).toContain('2');
  });

  it('TC-UI-73 opens the drawer when it is pressed', async () => {
    const onOpen = vi.fn();
    renderWithIntl(<AgentControlChip view={makeControlView()} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
