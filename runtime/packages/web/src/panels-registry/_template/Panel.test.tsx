// Every panel is tested as two instances with different config in one render (no shared module state) and in Vietnamese.
import { fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { renderWithIntl } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import type { PanelHost } from '../types.ts';
import { messages } from './i18n.ts';
import Panel from './Panel.tsx';

function useFakePanelState<T>(_key: string, initial: T): readonly [T, (next: T) => void] {
  return useState(initial);
}

function fakeHost(instanceId: string): PanelHost {
  return {
    instanceId,
    size: { width: 360, height: 240, compact: false },
    visible: true,
    inert: false,
    headingLevel: 2,
    domId: `lhost-${instanceId}`,
    context: { session: { selected: null }, folder: null },
    usePanelState: useFakePanelState,
    setStatus: () => undefined,
    navigate: { toSession: () => undefined, toPage: () => undefined },
    registerHandle: () => () => undefined,
    announce: () => undefined,
    log: () => undefined,
  };
}

const two = (
  <>
    <section aria-label="first">
      <Panel instanceId="one" config={{ rows: 1 }} host={fakeHost('one')} />
    </section>
    <section aria-label="second">
      <Panel instanceId="two" config={{ rows: 8 }} host={fakeHost('two')} />
    </section>
  </>
);

describe('the template panel', () => {
  it('keeps the config and the state of two instances apart', () => {
    renderWithIntl(two);
    const first = within(screen.getByRole('region', { name: 'first' }));
    const second = within(screen.getByRole('region', { name: 'second' }));
    expect(first.getByText(scopedMsg(messages, 'rows', { count: 1 }))).toBeInTheDocument();
    expect(second.getByText(scopedMsg(messages, 'rows', { count: 8 }))).toBeInTheDocument();
    fireEvent.click(first.getByRole('button', { name: scopedMsg(messages, 'add') }));
    expect(first.getByText(scopedMsg(messages, 'rows', { count: 2 }))).toBeInTheDocument();
    expect(second.getByText(scopedMsg(messages, 'rows', { count: 8 }))).toBeInTheDocument();
  });

  it('speaks Vietnamese', () => {
    renderWithIntl(two, { locale: 'vi' });
    expect(screen.getAllByRole('button', { name: scopedMsg(messages, 'add', undefined, 'vi') })).toHaveLength(2);
    expect(screen.getByText(scopedMsg(messages, 'rows', { count: 8 }, 'vi'))).toBeInTheDocument();
  });
});
