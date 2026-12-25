// LH-08, the boundary: a panel that throws is replaced by its crash card, can be tried again, is switched off at the third
// crash, and takes nothing else with it (the sibling panel and a mounted terminal view stay as they are).
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { createCrashLedger } from './crash-ledger.ts';
import { messages } from './i18n.ts';
import { InstanceBoundary } from './InstanceBoundary.tsx';

beforeEach(() => {
  // React and the boundary both report a caught error
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

function Flaky({ fails, mounted }: { fails: { left: number }; mounted?: () => void }) {
  if (fails.left > 0) throw new TypeError('made-up failure');
  useEffect(() => mounted?.(), [mounted]);
  return <p>the panel works</p>;
}

/** Stands for a terminal view: it counts how often it is mounted and unmounted. */
function TerminalStandIn({ life }: { life: (event: 'mount' | 'unmount') => void }) {
  useEffect(() => {
    life('mount');
    return () => {
      life('unmount');
    };
  }, [life]);
  return <p>terminal view</p>;
}

const retry = () => screen.queryByRole('button', { name: scopedMsg(messages, 'crash.retry') });

describe('LH-08 InstanceBoundary', () => {
  it('shows the name and the message of the error, and nothing of the stack', () => {
    renderWithIntl(
      <InstanceBoundary instanceId="one" ledger={createCrashLedger()}>
        <Flaky fails={{ left: Infinity }} />
      </InstanceBoundary>,
    );
    const card = screen.getByRole('alert');
    expect(within(card).getByRole('heading', { level: 2, name: scopedMsg(messages, 'crash.title') })).toBeVisible();
    expect(card).toHaveTextContent('TypeError: made-up failure');
    expect(card.textContent).not.toMatch(/at Flaky|\.tsx/);
  });

  it('mounts the panel again on Retry', async () => {
    const ledger = createCrashLedger();
    const fails = { left: Infinity };
    renderWithIntl(
      <InstanceBoundary instanceId="one" ledger={ledger}>
        <Flaky fails={fails} />
      </InstanceBoundary>,
    );
    fails.left = 0;
    await userEvent.click(retry()!);
    expect(screen.getByText('the panel works')).toBeInTheDocument();
    expect(ledger.count('one')).toBe(1);
  });

  it('removes Retry at the third crash, in words, and says the later ones quietly', async () => {
    const ledger = createCrashLedger();
    renderWithIntl(
      <StrictMode>
        <InstanceBoundary instanceId="one" ledger={ledger}>
          <Flaky fails={{ left: Infinity }} />
        </InstanceBoundary>
      </StrictMode>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(ledger.count('one')).toBe(1);
    await userEvent.click(retry()!);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(scopedMsg(messages, 'crash.title'));
    await userEvent.click(retry()!);
    expect(retry()).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(scopedMsg(messages, 'crash.off'));
    expect(ledger.isOff('one')).toBe(true);
    expect(ledger.count('one')).toBe(3);
  });

  it('does not mount a panel that is off', () => {
    const ledger = createCrashLedger();
    for (let n = 0; n < 3; n += 1) ledger.record('one');
    const mounted = vi.fn();
    renderWithIntl(
      <InstanceBoundary instanceId="one" ledger={ledger}>
        <Flaky fails={{ left: 0 }} mounted={mounted} />
      </InstanceBoundary>,
    );
    expect(mounted).not.toHaveBeenCalled();
    expect(screen.getByText(scopedMsg(messages, 'crash.off'))).toBeInTheDocument();
    expect(retry()).not.toBeInTheDocument();
  });

  it('does not raise an alert again for a panel that is off, even after the window', () => {
    const clock = { now: 0 };
    const ledger = createCrashLedger({ now: () => clock.now });
    for (let n = 0; n < 3; n += 1) ledger.record('one');
    clock.now = 600_000;
    renderWithIntl(
      <InstanceBoundary instanceId="one" ledger={ledger}>
        <p>never</p>
      </InstanceBoundary>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(scopedMsg(messages, 'crash.off'));
  });

  it('leaves a sibling panel and a mounted terminal view untouched', async () => {
    const ledger = createCrashLedger();
    const life = vi.fn<(event: 'mount' | 'unmount') => void>();
    renderWithIntl(
      <>
        <InstanceBoundary instanceId="broken" ledger={ledger}>
          <Flaky fails={{ left: Infinity }} />
        </InstanceBoundary>
        <InstanceBoundary instanceId="fine" ledger={ledger}>
          <Flaky fails={{ left: 0 }} />
        </InstanceBoundary>
        <InstanceBoundary instanceId="term" ledger={ledger}>
          <TerminalStandIn life={life} />
        </InstanceBoundary>
      </>,
    );
    const view = screen.getByText('terminal view');
    await userEvent.click(retry()!);
    await userEvent.click(retry()!);
    expect(screen.getByText('terminal view')).toBe(view);
    expect(screen.getByText('the panel works')).toBeInTheDocument();
    expect(life.mock.calls).toEqual([['mount']]);
    expect(ledger.count('fine')).toBe(0);
    expect(ledger.count('term')).toBe(0);
  });

  it('speaks Vietnamese', () => {
    renderWithIntl(
      <InstanceBoundary instanceId="one" ledger={createCrashLedger()}>
        <Flaky fails={{ left: Infinity }} />
      </InstanceBoundary>,
      { locale: 'vi' },
    );
    expect(screen.getByRole('heading', { name: scopedMsg(messages, 'crash.title', undefined, 'vi') })).toBeVisible();
    expect(screen.getByRole('button', { name: scopedMsg(messages, 'crash.retry', undefined, 'vi') })).toBeVisible();
  });
});
