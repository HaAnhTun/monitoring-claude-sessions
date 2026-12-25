// LH-09: the frame of an instance in its two chromes with the five status kinds, and the placeholder cards, in en and vi.
import { makeFinding } from '@mcs/shared/layout';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { PanelViewStatus } from '../lib/panel-status.ts';
import { msg } from '../test/msg.ts';
import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { CONFIG_FINDINGS_SHOWN } from './constants.ts';
import { messages } from './i18n.ts';
import { InstanceFrame } from './InstanceFrame.tsx';
import { PlaceholderCard } from './PlaceholderCard.tsx';

const asOf = Date.parse('2026-01-01T00:00:00Z');
const statuses: readonly PanelViewStatus[] = [
  { kind: 'ok', asOf },
  { kind: 'loading' },
  { kind: 'partial', asOf, notes: [{ text: 'git: stale', sampledAt: null }] },
  { kind: 'error', message: 'made-up reason', lastGoodAt: null },
  { kind: 'stale', asOf },
];

/** What the status line of a kind holds; nothing while all is well. */
const lineOf = (kind: PanelViewStatus['kind']): string =>
  ({
    ok: '',
    loading: msg('common.loading'),
    partial: msg('panels.status.partial'),
    error: msg('panels.status.errorLead'),
    stale: msg('panels.status.stale', { age: '' }).split(' ')[0] ?? '',
  })[kind];

const statusLine = (container: HTMLElement): HTMLElement => {
  const line = container.querySelector<HTMLElement>('.panel-status');
  if (line === null) throw new Error('no status line');
  return line;
};

describe('LH-09 InstanceFrame', () => {
  it.each(statuses)('frames a panel with a heading and the status $kind', (status) => {
    const { container } = renderWithIntl(
      <InstanceFrame chrome="frame" title="Mine" headingLevel={2} status={status}>
        <p>body</p>
      </InstanceFrame>,
    );
    const region = screen.getByRole('region', { name: 'Mine' });
    expect(within(region).getByRole('heading', { level: 2, name: 'Mine' })).toBeVisible();
    expect(region).toHaveAttribute('data-status', status.kind);
    expect(within(region).getByText('body')).toBeInTheDocument();
    const line = statusLine(container);
    expect(line).toHaveAttribute('role', 'status');
    if (status.kind === 'ok') expect(line).toBeEmptyDOMElement();
    else expect(line).toHaveTextContent(lineOf(status.kind));
    const dated = status.kind === 'ok' || status.kind === 'partial' || status.kind === 'stale';
    expect(region.querySelector('header time') !== null).toBe(dated);
  });

  it.each(statuses)('draws no card and no heading in the bare chrome, only the status $kind', (status) => {
    const { container } = renderWithIntl(
      <InstanceFrame chrome="bare" title="Mine" headingLevel={2} status={status}>
        <p>body</p>
      </InstanceFrame>,
    );
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(container.querySelector('.card')).toBeNull();
    const line = statusLine(container);
    if (status.kind === 'ok') expect(line).toBeEmptyDOMElement();
    else expect(line).toHaveTextContent(lineOf(status.kind));
  });

  it('says nothing and dates nothing for a panel that never reported', () => {
    const { container } = renderWithIntl(
      <InstanceFrame chrome="frame" title="Mine" headingLevel={2} status={null}>
        <p>body</p>
      </InstanceFrame>,
    );
    expect(statusLine(container)).toBeEmptyDOMElement();
    expect(container.querySelector('time')).toBeNull();
  });

  it.each(['frame', 'bare'] as const)(
    'AUD-65 a body that holds more than it shows is a named stop of Tab, one that fits is none (%s)',
    (chrome) => {
      const fits = renderWithIntl(
        <InstanceFrame chrome={chrome} title="Mine" headingLevel={2} status={null}>
          <p>body</p>
        </InstanceFrame>,
      );
      expect(fits.container.querySelector('[tabindex="0"]')).toBeNull();
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
      fits.unmount();

      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
      renderWithIntl(
        <InstanceFrame chrome={chrome} title="Mine" headingLevel={2} status={null}>
          <p>body</p>
        </InstanceFrame>,
      );
      expect(screen.getByRole('group', { name: 'Mine' })).toHaveAttribute('tabindex', '0');
      vi.restoreAllMocks();
    },
  );

  it('gives the owner of the page a focusable h1', () => {
    renderWithIntl(
      <InstanceFrame chrome="frame" title="Mine" headingLevel={1} status={null}>
        <p>body</p>
      </InstanceFrame>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Mine' })).toHaveAttribute('tabindex', '-1');
  });

  it.each(['frame', 'bare'] as const)('keeps the body mounted when the status changes (%s)', (chrome) => {
    const life = { mounts: 0 };
    function Body() {
      useEffect(() => {
        life.mounts += 1;
      }, []);
      return <p>body</p>;
    }
    const frame = (status: PanelViewStatus | null) => (
      <InstanceFrame chrome={chrome} title="Mine" headingLevel={2} status={status}>
        <Body />
      </InstanceFrame>
    );
    const view = renderWithIntl(frame(null));
    const body = screen.getByText('body');
    view.rerender(frame({ kind: 'loading' }));
    view.rerender(frame({ kind: 'ok', asOf }));
    expect(screen.getByText('body')).toBe(body);
    expect(life.mounts).toBe(1);
  });
});

const placeholder = (
  detail: 'unknown_type' | 'kind_task' | 'terminal' | 'hooks' | 'disabled' | 'source_off' | 'requires',
) =>
  ({
    kind: 'placeholder',
    id: 'one',
    use: 'ext.gone',
    reason: detail === 'unknown_type' ? 'unknown_type' : 'unavailable',
    detail,
    config: {},
    title: 'Mine',
  }) as const;

const REASONS = [
  ['unknown_type', 'placeholder.unknownType'],
  ['kind_task', 'placeholder.kindTask'],
  ['terminal', 'placeholder.terminal'],
  ['hooks', 'placeholder.hooks'],
  ['disabled', 'placeholder.disabled'],
  ['source_off', 'placeholder.sourceOff'],
  ['requires', 'placeholder.requires'],
] as const;

describe('LH-09 PlaceholderCard', () => {
  it.each(REASONS.flatMap(([detail, key]) => (['en', 'vi'] as const).map((locale) => [detail, key, locale] as const)))(
    'says why a panel is not there: %s (%s, %s)',
    (detail, key, locale) => {
      renderWithIntl(<PlaceholderCard state={placeholder(detail)} />, { locale });
      const title = scopedMsg(messages, 'placeholder.title', undefined, locale);
      expect(screen.getByRole('heading', { level: 2, name: title })).toBeVisible();
      expect(screen.getByText(scopedMsg(messages, key, undefined, locale))).toBeInTheDocument();
      const which = scopedMsg(messages, 'placeholder.panel', { id: 'one', type: 'ext.gone' }, locale);
      expect(screen.getByText(which)).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    },
  );

  const invalid = (count: number) =>
    ({
      kind: 'invalid-config',
      id: 'one',
      use: 'caw.demo',
      config: {},
      title: 'Mine',
      findings: Array.from({ length: count }, (_unused, n) =>
        makeFinding('config_invalid', `/field${String(n)}`, { hint: { issue: 'too_big' } }),
      ),
    }) as const;
  const problem = (field: string, locale: 'en' | 'vi' = 'en') =>
    scopedMsg(messages, 'config.finding', { field, problem: 'too_big' }, locale);

  it.each(['en', 'vi'] as const)('lists the fields of an invalid config (%s)', (locale) => {
    renderWithIntl(<PlaceholderCard state={invalid(2)} />, { locale });
    const title = scopedMsg(messages, 'config.title', undefined, locale);
    expect(screen.getByRole('heading', { level: 2, name: title })).toBeVisible();
    expect(screen.getByText(problem('field0', locale))).toBeVisible();
    expect(screen.getByText(problem('field1', locale))).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says only the problem where a finding names no field', () => {
    const findings = [makeFinding('config_invalid', '', { hint: { issue: 'by_the_port' } })];
    renderWithIntl(<PlaceholderCard state={{ ...invalid(0), findings }} />);
    expect(screen.getByRole('listitem').textContent).toBe('by_the_port');
  });

  it('puts the problems after the fifth behind a disclosure', async () => {
    expect(CONFIG_FINDINGS_SHOWN).toBe(5);
    renderWithIntl(<PlaceholderCard state={invalid(7)} />);
    expect(screen.getByText(problem('field4'))).toBeVisible();
    expect(screen.getByText(problem('field5'))).not.toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: scopedMsg(messages, 'config.more', { count: 2 }) }));
    expect(screen.getByText(problem('field6'))).toBeVisible();
  });
});
