// LH-08 and LH-09: the object a panel learns about its host, its state store, and the `renderPanel` helper of panel tests.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Profiler, useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { useI18n } from '../i18n/context.ts';
import type { PanelHost, PanelProps } from '../panels-registry/types.ts';
import { createTestHost, renderPanel } from '../test/panel-host.tsx';
import { createPanelStateStore } from './panel-state.ts';
import { useInstanceStatus, usePanelHost } from './usePanelHost.ts';

function Nested({ seen }: { seen: (host: PanelHost) => void }) {
  seen(usePanelHost());
  return null;
}

function Counter({ config, host }: PanelProps<{ step: number }>) {
  const [count, setCount] = host.usePanelState('count', 0);
  const [label] = usePanelHost().usePanelState<string | null>('label', null);
  return (
    <button
      type="button"
      onClick={() => {
        setCount(count + config.step);
      }}
    >
      {count} {label ?? 'none'}
    </button>
  );
}

describe('LH-08 usePanelHost', () => {
  it('passes on only the selected session and the folder, frozen', () => {
    let seen: PanelHost | undefined;
    const session = { selected: 's-one', select: () => undefined, stop: () => undefined };
    const { host } = renderPanel(() => <Nested seen={(value) => (seen = value)} />, {
      config: {},
      host: { context: { session, folder: 'f-one' } },
    });
    expect(seen).toBe(host);
    expect(seen?.context).toEqual({ session: { selected: 's-one' }, folder: 'f-one' });
    expect(Object.keys(seen?.context.session ?? {})).toEqual(['selected']);
    expect([seen, seen?.context, seen?.context.session, seen?.size].every((part) => Object.isFrozen(part))).toBe(true);
  });

  it('fails outside a panel', () => {
    expect(() => render(<Nested seen={() => undefined} />)).toThrow('usePanelHost');
  });

  it('logs a code and never anything else', () => {
    const { host, record } = createTestHost();
    host.log('rows_failed');
    host.log('could not read a file of the user');
    expect(record.logged).toEqual(['rows_failed', 'log_code_invalid']);
  });
});

describe('LH-09 usePanelState', () => {
  it('survives a re-render and a new mount of the same instance, and is apart per instance', async () => {
    const state = createPanelStateStore();
    const options = { config: { step: 2 }, host: { state } };
    const first = renderPanel(Counter, options);
    await userEvent.click(screen.getByRole('button', { name: '0 none' }));
    first.rerender(<Counter instanceId="one" config={{ step: 2 }} host={first.host} />);
    expect(screen.getByRole('button', { name: '2 none' })).toBeInTheDocument();
    first.unmount();

    const again = renderPanel(Counter, options);
    expect(screen.getByRole('button', { name: '2 none' })).toBeInTheDocument();
    again.unmount();

    renderPanel(Counter, { ...options, instanceId: 'two' });
    expect(screen.getByRole('button', { name: '0 none' })).toBeInTheDocument();
  });

  it('keeps the first initial value, so a fresh object each render does not loop', () => {
    function Fresh({ host }: PanelProps) {
      const [value] = host.usePanelState('list', ['a']);
      return <p>{value.join()}</p>;
    }
    renderPanel(Fresh, { config: {} });
    expect(screen.getByText('a')).toBeInTheDocument();
  });
});

describe('LH-09 useInstanceStatus', () => {
  it('starts with no report and ignores an equal status, so a panel may report on every render', () => {
    const rendered = vi.fn();
    function Owner() {
      const [status, setStatus] = useInstanceStatus();
      useEffect(() => {
        // a new object each time, the same report
        setStatus({ kind: 'ok', asOf: 1 });
      });
      return <p>{status?.kind ?? 'silent'}</p>;
    }
    render(
      <Profiler id="owner" onRender={rendered}>
        <Owner />
      </Profiler>,
    );
    expect(screen.getByText('ok')).toBeInTheDocument();
    expect(rendered.mock.calls.length).toBeLessThan(4);
  });
});

describe('LH-09 renderPanel', () => {
  it('records what the panel tells its host, in the language asked for', () => {
    function Talker({ instanceId, host }: PanelProps) {
      const { locale } = useI18n();
      useEffect(() => {
        host.setStatus({ kind: 'loading' });
        host.announce('words');
        host.navigate.toSession('s-two');
        host.navigate.toPage('search');
        return host.registerHandle({ focus: () => undefined });
      }, [host]);
      return (
        <p>
          {instanceId} {locale}
        </p>
      );
    }
    const view = renderPanel(Talker, { config: {}, locale: 'vi' });
    expect(screen.getByText('one vi')).toBeInTheDocument();
    expect(view.record).toMatchObject({
      statuses: [{ kind: 'loading' }],
      announced: ['words'],
      sessions: ['s-two'],
      pages: ['search'],
    });
    expect(view.record.handles.size).toBe(1);
    view.unmount();
    expect(view.record.handles.size).toBe(0);
  });
});
