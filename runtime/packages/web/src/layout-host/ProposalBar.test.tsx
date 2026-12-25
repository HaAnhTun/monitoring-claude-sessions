// DP-12 (ADR 0127, 0131): the consent line of the proposal bar. A proposal that adds or changes a `caw.data` panel says what
// that panel reads, how sensitive it is and how often it asks, before the person applies. The other states of the bar are
// tested on the Workspace page in `layout-pipeline.test.tsx`.
// CAW-221: Apply waits until the detail of exactly that proposal is loaded, since the lines above it come from the detail.
import {
  DATA_SOURCES,
  DEFAULT_LAYOUT,
  EXAMPLE_DATA_PANELS,
  type LayoutChange,
  type LayoutDocument,
  PENDING_CHANGES_MAX,
  type PendingSummary,
  type Proposal,
} from '@mcs/shared/layout';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { Locale } from '../i18n/types.ts';
import { createFakeApi, errorResponse, type FakeHandlers } from '../test/fake-api.ts';
import { makeAuthSession, makeInstance } from '../test/fixtures/index.ts';
import { layoutHash, makePendingSummary, makeProposal, proposalId } from '../test/fixtures/layout.ts';
import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { messages } from './i18n.ts';
import { ProposalBar } from './ProposalBar.tsx';

const say = (key: keyof (typeof messages)['en'], args?: Record<string, string | number>, locale: Locale = 'en') =>
  scopedMsg(messages, key, args, locale);

type Config = LayoutDocument['panels'][string]['config'];

function configOf(id: string): Config {
  const example = EXAMPLE_DATA_PANELS.find((one) => one.id === id);
  if (example === undefined) throw new Error(`no example ${id}`);
  return example.config as Config;
}

/** The default layout with more instances: the bar reads their type and config, never where they are placed. */
function withPanels(panels: LayoutDocument['panels']): LayoutDocument {
  return { ...DEFAULT_LAYOUT, panels: { ...DEFAULT_LAYOUT.panels, ...panels } };
}

const added = (...ids: string[]): LayoutChange[] => ids.map((panel) => ({ kind: 'added', panel }));

function renderBar(proposal: Partial<Proposal>, locale: Locale = 'en') {
  const instance = makeInstance({ kind: 'user' });
  const api = createFakeApi({
    instance: () => instance,
    authSession: () => makeAuthSession(true),
    layoutProposalGet: () => ({ proposal: makeProposal(proposal) }),
  });
  renderWithIntl(
    <ProposalBar
      pending={makePendingSummary({
        id: proposalId(1),
        changes: (proposal.changes ?? []).slice(0, PENDING_CHANGES_MAX),
      })}
      busy={null}
      claimFocus={() => false}
      onPreview={vi.fn()}
      onApply={vi.fn()}
      onReject={vi.fn()}
    />,
    { api, instance, locale },
  );
  return api;
}

const reads = (locale: Locale = 'en') =>
  screen.findByRole('list', { name: say('proposal.data.list', undefined, locale) });
const noReads = () => screen.queryByRole('list', { name: say('proposal.data.list') });

/** Resolves once the proposal itself is on the screen: its assumption is only known from the answer. */
async function loaded(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByRole('button', { name: say('proposal.assumptions', { count: 1 }) })).toBeInTheDocument();
  });
}

const AGENT_FIELDS = 'label, sessionId, kind, state.state, lastActivityAt, usage.total';

function lineOf(
  locale: Locale,
  facts: { panel: string; source: 'agents' | 'usage'; seconds: number; fields: string; query: string },
): string {
  const { panel, source, seconds, fields, query } = facts;
  return [
    say(
      'proposal.data.line',
      {
        panel,
        source,
        dataClass: say(`proposal.data.${DATA_SOURCES[source].dataClass}`, undefined, locale),
        seconds,
      },
      locale,
    ),
    say('proposal.data.fields', { fields }, locale),
    say('proposal.data.query', { query }, locale),
  ].join(' ');
}

describe('DP-12 the consent line of a data panel', () => {
  it.each(['en', 'vi'] as const)('says what an added panel reads, its data class and refresh in %s', async (locale) => {
    const api = renderBar(
      { doc: withPanels({ agents: { use: 'caw.data', config: configOf('agents-table') } }), changes: added('agents') },
      locale,
    );
    const items = within(await reads(locale)).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      lineOf(locale, {
        panel: 'agents',
        source: 'agents',
        seconds: 10,
        fields: AGENT_FIELDS,
        query: 'state=active, limit=20',
      }),
    ]);
    expect(api.violations).toEqual([]);
  });

  it('says the new reading of a changed panel, one line for each panel', async () => {
    renderBar({
      doc: withPanels({
        agents: { use: 'caw.data', config: { ...configOf('agents-table'), refreshSeconds: 30 } },
        figures: { use: 'caw.data', config: configOf('usage-stats') },
      }),
      changes: [...added('figures'), { kind: 'configured', panel: 'agents' }],
    });
    const items = within(await reads()).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      lineOf('en', {
        panel: 'figures',
        source: 'usage',
        seconds: 60,
        fields: 'totals.usage.total, totals.usage.output, totals.sessions',
        query: 'range=24h, groupBy=model',
      }),
      lineOf('en', {
        panel: 'agents',
        source: 'agents',
        seconds: 30,
        fields: AGENT_FIELDS,
        query: 'state=active, limit=20',
      }),
    ]);
  });

  it('says that figures which only count read the number of rows', async () => {
    const view = { kind: 'stats', tiles: [{ label: 'Agents', value: { agg: 'count' }, render: 'number' }] };
    renderBar({
      doc: withPanels({ counted: { use: 'caw.data', config: { source: 'agents', view } } }),
      changes: added('counted'),
    });
    expect(await reads()).toHaveTextContent(say('proposal.data.rows'));
  });

  it('draws a query value of the config as text, never as markup', async () => {
    const config = {
      source: 'sessions',
      query: { q: '<img src=x onerror=alert(1)>' },
      view: { kind: 'list', primary: { field: 'label', render: 'text' } },
    };
    renderBar({ doc: withPanels({ hostile: { use: 'caw.data', config } }), changes: added('hostile') });
    const list = await reads();
    expect(list).toHaveTextContent('q=<img src=x onerror=alert(1)>');
    expect(list.querySelector('img')).toBeNull();
  });

  it('repeats no query value that carries a direction override: such a config is not valid', async () => {
    const config = {
      source: 'sessions',
      query: { q: 'safe\u202Etxt' },
      view: { kind: 'list', primary: { field: 'label', render: 'text' } },
    };
    renderBar({
      doc: withPanels({ hostile: { use: 'caw.data', config } }),
      assumptions: ['FIXTURE an assumption'],
      changes: added('hostile'),
    });
    await loaded();
    expect(noReads()).toBeNull();
  });

  it('has no line for a panel that is only moved, hidden or retitled, nor for another type', async () => {
    renderBar({
      doc: withPanels({ agents: { use: 'caw.data', config: configOf('agents-table') } }),
      assumptions: ['FIXTURE an assumption'],
      changes: [
        { kind: 'moved', panel: 'agents' },
        { kind: 'hidden', panel: 'agents' },
        { kind: 'retitled', panel: 'agents' },
        { kind: 'removed', panel: 'gone' },
        { kind: 'configured', panel: 'terminal' },
      ],
    });
    await loaded();
    expect(noReads()).toBeNull();
  });

  it('has no line for a config that is not valid: the problems of the proposal say why', async () => {
    renderBar({
      doc: withPanels({ broken: { use: 'caw.data', config: { source: 'files' } } }),
      assumptions: ['FIXTURE an assumption'],
      changes: added('broken'),
    });
    await loaded();
    expect(noReads()).toBeNull();
  });
});

describe('CAW-221 Apply waits for the detail of the proposal', () => {
  const doc = withPanels({ agents: { use: 'caw.data', config: configOf('agents-table') } });
  const detail = (overrides: Partial<Proposal> = {}) => makeProposal({ doc, changes: added('agents'), ...overrides });
  const summary = (overrides: Partial<PendingSummary> = {}) =>
    makePendingSummary({ id: proposalId(1), changes: added('agents'), ...overrides });

  function renderWaiting(
    answer: NonNullable<FakeHandlers['layoutProposalGet']>,
    { pending = summary(), locale = 'en' }: { pending?: PendingSummary; locale?: Locale } = {},
  ) {
    const instance = makeInstance({ kind: 'user' });
    const api = createFakeApi({
      instance: () => instance,
      authSession: () => makeAuthSession(true),
      layoutProposalGet: answer,
    });
    const onApply = vi.fn();
    const bar = (shown: PendingSummary) => (
      <ProposalBar
        pending={shown}
        busy={null}
        claimFocus={() => false}
        onPreview={vi.fn()}
        onApply={onApply}
        onReject={vi.fn()}
      />
    );
    const view = renderWithIntl(bar(pending), { api, instance, locale });
    const show = (next: PendingSummary) => {
      view.rerender(bar(next));
    };
    return { api, onApply, show };
  }

  const control = (key: 'proposal.apply' | 'proposal.preview' | 'proposal.reject', locale: Locale = 'en') =>
    screen.getByRole('button', { name: say(key, undefined, locale) });
  const retry = () => screen.queryByRole('button', { name: say('proposal.retry') });
  const notLoaded = () => screen.findByText(say('proposal.notLoaded'));

  async function applyIsOffered(): Promise<void> {
    await waitFor(() => {
      expect(control('proposal.apply')).toBeEnabled();
    });
  }

  it.each(['en', 'vi'] as const)('offers no Apply while the detail loads, and says why (%s)', async (locale) => {
    const { onApply } = renderWaiting(() => new Promise<never>(() => undefined), { locale });
    const why = say('proposal.loading', undefined, locale);
    expect(await screen.findByText(why)).toBeVisible();
    expect(control('proposal.apply', locale)).toBeDisabled();
    expect(control('proposal.apply', locale)).toHaveAccessibleDescription(why);
    expect(control('proposal.preview', locale)).toBeEnabled();
    expect(control('proposal.reject', locale)).toBeEnabled();
    expect(screen.queryByRole('button', { name: say('proposal.retry', undefined, locale) })).toBeNull();
    await userEvent.click(control('proposal.apply', locale));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('offers no Apply when the detail fails to load, and a retry reads it again', async () => {
    let tries = 0;
    const { api, onApply } = renderWaiting(() => {
      tries += 1;
      return tries === 1 ? errorResponse('internal_error') : { proposal: detail() };
    });
    expect(await notLoaded()).toBeVisible();
    expect(control('proposal.apply')).toBeDisabled();
    expect(control('proposal.apply')).toHaveAccessibleDescription(say('proposal.notLoaded'));
    expect(noReads()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: say('proposal.retry') }));
    expect(await reads()).toBeInTheDocument();
    await applyIsOffered();
    expect(retry()).toBeNull();
    expect(screen.queryByText(say('proposal.notLoaded'))).toBeNull();
    await userEvent.click(control('proposal.apply'));
    expect(onApply.mock.calls).toEqual([[layoutHash(2)]]);
    expect(api.callsTo('layoutProposalGet')).toHaveLength(2);
  });

  it('offers no Apply on the detail of another candidate than the one Apply would send', async () => {
    renderWaiting(() => ({ proposal: detail({ candidateHash: layoutHash(3) }) }));
    await notLoaded();
    expect(control('proposal.apply')).toBeDisabled();
    expect(noReads()).toBeNull();
    expect(retry()).toBeEnabled();
  });

  // the changes are told against the served layout: a detail read before that changed may leave a data panel out
  it.each([
    ['fewer changes', []],
    ['another kind', [{ kind: 'moved', panel: 'agents' }]],
    ['another panel', added('figures')],
  ] as const)(
    'offers no Apply on a detail with %s than the summary, until it is read again',
    async (_name, changes) => {
      let current = detail({ changes: [...changes] });
      renderWaiting(() => ({ proposal: current }));
      await notLoaded();
      expect(control('proposal.apply')).toBeDisabled();
      current = detail();
      await userEvent.click(screen.getByRole('button', { name: say('proposal.retry') }));
      expect(await reads()).toBeInTheDocument();
      await applyIsOffered();
    },
  );

  it('reads the detail again by itself when the summary changes under the same id', async () => {
    let current = detail();
    const { api, onApply, show } = renderWaiting(() => ({ proposal: current }));
    await applyIsOffered();
    current = detail({ candidateHash: layoutHash(3) });
    show(summary({ candidateHash: layoutHash(3) }));
    expect(control('proposal.apply')).toBeDisabled();
    await applyIsOffered();
    await userEvent.click(control('proposal.apply'));
    expect(onApply.mock.calls).toEqual([[layoutHash(3)]]);
    expect(api.callsTo('layoutProposalGet')).toHaveLength(2);
  });

  it('compares as many changes as the summary carries', async () => {
    const many = added(...Array.from({ length: PENDING_CHANGES_MAX + 2 }, (_, index) => `gone-${String(index)}`));
    renderWaiting(() => ({ proposal: detail({ changes: many }) }), {
      pending: summary({ changes: many.slice(0, PENDING_CHANGES_MAX) }),
    });
    await applyIsOffered();
  });
});
