// CAW-222: Apply on the preview banner is the same consent as on the proposal bar (ADR 0127, 0131), so the banner says what each
// data panel reads, what the proposer assumed and which permissions are added, and Apply waits until the detail of exactly
// that proposal, read for the layout that is served now, has loaded. That the two show the same lines is tested on the
// Workspace page in `layout-pipeline.test.tsx`.
import {
  DATA_SOURCES,
  DEFAULT_LAYOUT,
  EXAMPLE_DATA_PANELS,
  type LayoutChange,
  type LayoutDocument,
  type LayoutGetResponse,
  type PendingSummary,
  type Proposal,
} from '@mcs/shared/layout';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { usePreviewProposal } from '../data/hooks/usePreviewProposal.ts';
import { qk } from '../data/query-keys.ts';
import type { Locale } from '../i18n/types.ts';
import { createFakeApi, errorResponse, type FakeHandlers } from '../test/fake-api.ts';
import { makeAuthSession, makeInstance } from '../test/fixtures/index.ts';
import {
  layoutHash,
  makeLayoutSnapshot,
  makePendingSummary,
  makeProposal,
  proposalId,
} from '../test/fixtures/layout.ts';
import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { messages } from './i18n.ts';
import { PreviewBanner } from './PreviewBanner.tsx';

const PID = proposalId(1);

const say = (key: keyof (typeof messages)['en'], args?: Record<string, string | number>, locale: Locale = 'en') =>
  scopedMsg(messages, key, args, locale);

function configOf(id: string): LayoutDocument['panels'][string]['config'] {
  const example = EXAMPLE_DATA_PANELS.find((one) => one.id === id);
  if (example === undefined) throw new Error(`no example ${id}`);
  return example.config as LayoutDocument['panels'][string]['config'];
}

const DOC: LayoutDocument = {
  ...DEFAULT_LAYOUT,
  panels: { ...DEFAULT_LAYOUT.panels, agents: { use: 'caw.data', config: configOf('agents-table') } },
};
const ADDED: LayoutChange[] = [{ kind: 'added', panel: 'agents' }];
const MOVED: LayoutChange[] = [{ kind: 'moved', panel: 'terminal' }];

const detail = (overrides: Partial<Proposal> = {}) =>
  makeProposal({
    doc: DOC,
    changes: ADDED,
    assumptions: ['FIXTURE an assumption'],
    permissions: ['FIXTURE a permission'],
    ...overrides,
  });

const summary = (overrides: Partial<PendingSummary> = {}) =>
  makePendingSummary({ id: PID, changes: ADDED, ...overrides });

const served = (pending: PendingSummary | null = summary(), revision = 1) =>
  makeLayoutSnapshot({ revision, pending, pendingCount: pending === null ? 0 : 1 });

interface Options {
  snapshot?: LayoutGetResponse | undefined;
  locale?: Locale;
}

/** The banner as the host gives it a preview: what has been read of the proposal, `loading` before that. */
function renderBanner(answer: NonNullable<FakeHandlers['layoutProposalGet']>, options: Options = {}) {
  const locale = options.locale ?? 'en';
  const instance = makeInstance({ kind: 'user' });
  const api = createFakeApi({
    instance: () => instance,
    authSession: () => makeAuthSession(true),
    layoutProposalGet: answer,
  });
  const onApply = vi.fn();
  function Banner({ snapshot }: { snapshot: LayoutGetResponse | undefined }) {
    const { data } = usePreviewProposal(PID);
    return (
      <PreviewBanner
        preview={{ pid: PID, status: data === undefined ? 'loading' : 'ready', proposal: data }}
        snapshot={snapshot}
        busy={null}
        claimFocus={() => false}
        onApply={onApply}
        onReject={vi.fn()}
        onExit={vi.fn()}
      />
    );
  }
  const first = 'snapshot' in options ? options.snapshot : served();
  const view = renderWithIntl(<Banner snapshot={first} />, { api, instance, locale });
  // what a refused write, a resync of the stream or a reconnect does: the query is read again, not by the banner
  const readElsewhere = () =>
    act(() => view.queryClient.invalidateQueries({ queryKey: qk.layout(instance.instanceId) }));
  const show = (snapshot: LayoutGetResponse | undefined) => {
    view.rerender(<Banner snapshot={snapshot} />);
  };
  return { api, onApply, show, readElsewhere };
}

const apply = (locale: Locale = 'en') => screen.getByRole('button', { name: say('proposal.apply', undefined, locale) });
const retry = () => screen.queryByRole('button', { name: say('proposal.retry') });
const readings = () => screen.queryByRole('list', { name: say('proposal.data.list') });

async function applyIsOffered(): Promise<void> {
  await waitFor(() => {
    expect(apply()).toBeEnabled();
  });
}

/** A detail that answers once, then waits for `release`. */
function answerThenHold(first: () => Proposal, later: () => Proposal) {
  let tries = 0;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answer = async () => {
    tries += 1;
    if (tries === 1) return { proposal: first() };
    await held;
    return { proposal: later() };
  };
  return {
    answer,
    release: () => {
      release();
    },
  };
}

describe('CAW-222 the consent lines of the preview banner', () => {
  it.each(['en', 'vi'] as const)(
    'says what a data panel reads and what is assumed and permitted (%s)',
    async (locale) => {
      const { api } = renderBanner(() => ({ proposal: detail() }), { locale });
      expect(await screen.findByRole('list', { name: say('proposal.data.list', undefined, locale) })).toHaveTextContent(
        say(`proposal.data.${DATA_SOURCES.agents.dataClass}`, undefined, locale),
      );
      expect(screen.getByText(say('proposal.permissions', undefined, locale))).toBeVisible();
      expect(screen.getByText('FIXTURE a permission')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: say('proposal.assumptions', { count: 1 }, locale) }));
      expect(screen.getByText('FIXTURE an assumption')).toBeVisible();
      await waitFor(() => {
        expect(apply(locale)).toBeEnabled();
      });
      // the first read, and the one made for the served layout: it does not go on reading
      expect(api.callsTo('layoutProposalGet')).toHaveLength(2);
      expect(api.violations).toEqual([]);
    },
  );

  it.each(['en', 'vi'] as const)('keeps Apply off while the detail is read, and says why (%s)', async (locale) => {
    const { answer, release } = answerThenHold(detail, detail);
    const { onApply } = renderBanner(answer, { locale });
    const why = say('proposal.loading', undefined, locale);
    expect(await screen.findByText(why)).toBeVisible();
    expect(apply(locale)).toBeDisabled();
    expect(apply(locale)).toHaveAccessibleDescription(why);
    await userEvent.click(apply(locale));
    expect(onApply).not.toHaveBeenCalled();
    release();
    await waitFor(() => {
      expect(apply(locale)).toBeEnabled();
    });
    expect(screen.queryByText(why)).toBeNull();
    await userEvent.click(apply(locale));
    expect(onApply.mock.calls).toEqual([[PID, layoutHash(2)]]);
  });

  it('keeps Apply off when the detail cannot be read again, and a retry reads it', async () => {
    let tries = 0;
    const { onApply } = renderBanner(() => {
      tries += 1;
      return tries === 2 ? errorResponse('internal_error') : { proposal: detail() };
    });
    expect(await screen.findByText(say('proposal.notLoaded'))).toBeVisible();
    expect(apply()).toBeDisabled();
    expect(apply()).toHaveAccessibleDescription(say('proposal.notLoaded'));
    await userEvent.click(screen.getByRole('button', { name: say('proposal.retry') }));
    await applyIsOffered();
    expect(retry()).toBeNull();
    expect(screen.queryByText(say('proposal.notLoaded'))).toBeNull();
    await userEvent.click(apply());
    expect(onApply.mock.calls).toEqual([[PID, layoutHash(2)]]);
  });

  it('keeps the retry offered after a failed read that another read of the query followed', async () => {
    let tries = 0;
    const { api, readElsewhere } = renderBanner(() => {
      tries += 1;
      return tries === 2 ? errorResponse('internal_error') : { proposal: detail() };
    });
    expect(await screen.findByText(say('proposal.notLoaded'))).toBeVisible();
    await readElsewhere();
    expect(api.callsTo('layoutProposalGet')).toHaveLength(3);
    await waitFor(() => {
      expect(readings()).toBeInTheDocument();
    });
    // nothing is in flight: the banner does not say that it is loading
    expect(screen.queryByText(say('proposal.loading'))).toBeNull();
    expect(apply()).toBeDisabled();
    expect(apply()).toHaveAccessibleDescription(say('proposal.notLoaded'));
    await userEvent.click(screen.getByRole('button', { name: say('proposal.retry') }));
    await applyIsOffered();
    expect(retry()).toBeNull();
  });

  it('offers Apply when the served layout changes while the detail is read', async () => {
    const { answer, release } = answerThenHold(detail, detail);
    const { api, show } = renderBanner(answer);
    await waitFor(() => {
      expect(api.callsTo('layoutProposalGet')).toHaveLength(2);
    });
    // the read for the new layout takes the place of the one in flight, whose promise then ends after it
    show(served(summary(), 2));
    await waitFor(() => {
      expect(api.callsTo('layoutProposalGet')).toHaveLength(3);
    });
    expect(apply()).toBeDisabled();
    release();
    await applyIsOffered();
  });

  it('offers no Apply on a detail that lists other changes than the summary, until it is read again', async () => {
    let current = detail({ changes: MOVED });
    renderBanner(() => ({ proposal: current }));
    expect(await screen.findByText(say('proposal.notLoaded'))).toBeVisible();
    expect(apply()).toBeDisabled();
    // the lines of an outdated detail are not those of the change that would be applied
    expect(screen.queryByText('FIXTURE a permission')).toBeNull();
    current = detail();
    await userEvent.click(screen.getByRole('button', { name: say('proposal.retry') }));
    await waitFor(() => {
      expect(readings()).toBeInTheDocument();
    });
    await applyIsOffered();
  });

  it('offers no Apply on the detail of another candidate than the summary has', async () => {
    renderBanner(() => ({ proposal: detail({ candidateHash: layoutHash(3) }) }));
    expect(await screen.findByText(say('proposal.notLoaded'))).toBeVisible();
    expect(apply()).toBeDisabled();
    expect(readings()).toBeNull();
  });

  it('reads the detail again when the served layout changes, also for a proposal that is not the newest', async () => {
    // another proposal is the newest one, so no summary says what the previewed one changes
    const other = summary({ id: proposalId(2), changes: MOVED });
    let current = detail({ changes: MOVED });
    const { api, show } = renderBanner(() => ({ proposal: current }), { snapshot: served(other) });
    await applyIsOffered();
    expect(readings()).toBeNull();
    const before = api.callsTo('layoutProposalGet').length;
    // the person switched the layout: against it the previewed proposal adds a data panel
    current = detail();
    show(served(other, 2));
    expect(apply()).toBeDisabled();
    await waitFor(() => {
      expect(readings()).toBeInTheDocument();
    });
    await applyIsOffered();
    expect(api.callsTo('layoutProposalGet').length).toBeGreaterThan(before);
  });

  it('offers no Apply while the page does not know the served layout', async () => {
    const { show } = renderBanner(() => ({ proposal: detail() }), { snapshot: undefined });
    expect(await screen.findByText(say('proposal.loading'))).toBeVisible();
    await waitFor(() => {
      expect(readings()).toBeInTheDocument();
    });
    expect(apply()).toBeDisabled();
    show(served());
    await applyIsOffered();
  });

  it('offers no Apply for a proposal that is stale, and says why', async () => {
    renderBanner(() => ({ proposal: detail({ status: 'stale' }) }));
    expect(await screen.findByText(say('proposal.stale'))).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByText(say('proposal.loading'))).toBeNull();
    });
    expect(apply()).toBeDisabled();
  });

  it('keeps Apply off while the summary counts errors', async () => {
    const { show } = renderBanner(() => ({ proposal: detail() }), {
      snapshot: served(summary({ findings: { errors: 1, warnings: 0 } })),
    });
    await waitFor(() => {
      expect(readings()).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.queryByText(say('proposal.loading'))).toBeNull();
    });
    expect(apply()).toBeDisabled();
    show(served(summary(), 2));
    await applyIsOffered();
  });
});
