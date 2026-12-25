// LH-22 and LH-23 (ADR 0127): the browser side of a proposed change on the fakes of the Workspace. The proposal bar in each of
// its states, the preview that opens no socket and writes nothing, the undo notice, and the layout menu.
import {
  applyOps,
  BOOTSTRAP_PANEL_FACTS,
  BUILTIN_PANELS,
  catalogueFromDefinitions,
  createStaticCatalogue,
  DEFAULT_LAYOUT,
  EXAMPLE_DATA_PANELS,
  type LayoutDocument,
  type LayoutGetResponse,
  type Proposal,
} from '@mcs/shared/layout';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { qk } from '../data/query-keys.ts';
import { useWorkspaceSessionContext } from '../pages/workspace/WorkspaceSessionContext.tsx';
import type { Locale } from '../i18n/types.ts';
import { errorResponse, etagged, type FakeHandlers } from '../test/fake-api.ts';
import { handshake, stubTerminalGates } from '../test/fake-terminal.ts';
import { makeInstance } from '../test/fixtures/index.ts';
import {
  layoutHash,
  makeLayoutList,
  makeLayoutSnapshot,
  makeMutationResponse,
  makePendingSummary,
  makeProposal,
  proposalId,
} from '../test/fixtures/layout.ts';
import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { workspaceRig, type WorkspaceRig } from '../test/workspace-rig.tsx';
import { UNDO_NOTICE_MS } from './constants.ts';
import { createCrashLedger } from './crash-ledger.ts';
import { messages } from './i18n.ts';
import { LayoutHost } from './LayoutHost.tsx';
import { createPanelStateStore } from './panel-state.ts';
import { UndoNotice } from './UndoNotice.tsx';
import { previewPidOf } from './usePreviewParam.ts';

const PID = proposalId(1);
const HOSTILE = 'FIXTURE <img src=x onerror=alert(1)> put the terminal on the left';

function moved(): LayoutDocument {
  const result = applyOps(
    DEFAULT_LAYOUT,
    [{ op: 'move', panel: 'terminal', side: 'left' }],
    createStaticCatalogue(BOOTSTRAP_PANEL_FACTS),
  );
  if (!result.ok) throw new Error('the test ops were refused');
  return result.doc;
}

const MOVED = moved();

const pendingOf = (overrides: Parameters<typeof makePendingSummary>[0] = {}) =>
  makePendingSummary({ request: HOSTILE, changes: [{ kind: 'moved', panel: 'terminal' }], ...overrides });

const proposalOf = (overrides: Partial<Proposal> = {}) =>
  makeProposal({
    doc: MOVED,
    request: HOSTILE,
    assumptions: ['FIXTURE left means before the list'],
    changes: [{ kind: 'moved', panel: 'terminal' }],
    ...overrides,
  });

const waiting = (overrides: Parameters<typeof makePendingSummary>[0] = {}) =>
  makeLayoutSnapshot({ pending: pendingOf(overrides), pendingCount: 1 });

const applied = (): LayoutGetResponse =>
  makeLayoutSnapshot({ revision: 2, seq: 2, hash: layoutHash(2), source: 'user', document: MOVED, canUndo: true });

interface World {
  snapshot: LayoutGetResponse;
  proposal: Proposal;
}

interface Options {
  snapshot?: LayoutGetResponse;
  proposal?: Proposal;
  handlers?: (world: World) => FakeHandlers;
  locale?: Locale;
  route?: string;
}

interface Rendered {
  rig: WorkspaceRig;
  world: World;
  search: () => string;
  /** Asks `GET /layout` again now, as the next poll does. */
  poll: () => Promise<void>;
}

function renderPipeline(options: Options = {}): Rendered {
  const world: World = {
    snapshot: options.snapshot ?? makeLayoutSnapshot(),
    proposal: options.proposal ?? proposalOf(),
  };
  const served = (next: LayoutGetResponse) => {
    world.snapshot = next;
    return makeMutationResponse(next);
  };
  const rig = workspaceRig({
    handlers: {
      instance: () => makeInstance({ kind: 'user' }),
      layoutGet: () => etagged(world.snapshot, `W/"${String(world.snapshot.revision)}-fixture"`),
      layoutList: () => makeLayoutList(),
      layoutReportPost: () => ({ accepted: true, rolledBack: false }),
      layoutProposalGet: () => ({ proposal: world.proposal }),
      layoutProposalApply: () => served(applied()),
      layoutProposalReject: () => {
        world.snapshot = makeLayoutSnapshot({ revision: 2 });
        return { snapshot: world.snapshot };
      },
      ...options.handlers?.(world),
    },
  });
  const ledger = createCrashLedger();
  const state = createPanelStateStore();
  let search = '';
  function Host() {
    const session = useWorkspaceSessionContext();
    search = useLocation().search;
    return <LayoutHost context={{ session: session.selected, folder: session.folder }} ledger={ledger} state={state} />;
  }
  const { queryClient, instance } = renderWithIntl(
    <rig.Session>
      <Host />
    </rig.Session>,
    {
      api: rig.api,
      instance: makeInstance({ kind: 'user' }),
      prefsStore: rig.prefsStore,
      locale: options.locale ?? 'en',
      route: options.route ?? '/?session=fixture-term-1',
      wrap: rig.wrap,
    },
  );
  const poll = () => act(() => queryClient.refetchQueries({ queryKey: qk.layout(instance.instanceId), exact: true }));
  return { rig, world, search: () => search, poll };
}

const say = (key: keyof (typeof messages)['en'], args?: Record<string, string | number>, locale: Locale = 'en') =>
  scopedMsg(messages, key, args, locale);

const bar = (locale: Locale = 'en') => screen.findByRole('region', { name: say('proposal.region', undefined, locale) });
const noBar = () => screen.queryByRole('region', { name: say('proposal.region') });
const banner = () => screen.findByRole('region', { name: say('preview.region') });
const button = (scope: HTMLElement, key: keyof (typeof messages)['en'], locale: Locale = 'en') =>
  within(scope).getByRole('button', { name: say(key, undefined, locale) });

/** Apply of the proposal bar, once the detail of the proposal is there and it is offered. */
async function offeredApply(scope: HTMLElement): Promise<HTMLElement> {
  const apply = button(scope, 'proposal.apply');
  await waitFor(() => {
    expect(apply).toBeEnabled();
  });
  return apply;
}

const openSockets = (rig: WorkspaceRig) => rig.fake.sockets.instances.filter((socket) => !socket.closed);
/** The writes of the person. The render report the page sends by itself (ADR 0122) changes nothing and is left out. */
const posts = (rig: WorkspaceRig) =>
  rig.api.calls.filter((call) => call.method !== 'GET' && call.id !== 'layoutReportPost');

/** Waits until one terminal socket is open and plays the server side of it. */
async function live(rig: WorkspaceRig): Promise<void> {
  await waitFor(() => {
    expect(openSockets(rig)).toHaveLength(1);
  });
  act(() => {
    handshake(rig.fake.sockets.last(), { cols: 120, rows: 30 });
  });
}

beforeEach(() => {
  stubTerminalGates();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LH-22 the proposal bar', () => {
  it('is not there while nothing waits', async () => {
    const { rig } = renderPipeline();
    await screen.findByRole('button', { name: say('switcher.menu') });
    expect(noBar()).toBeNull();
    expect(rig.api.callsTo('layoutProposalGet')).toEqual([]);
  });

  it.each(['en', 'vi'] as const)('shows the request as text, the changes and the assumptions (%s)', async (locale) => {
    const { rig } = renderPipeline({ snapshot: waiting(), locale });
    const region = await bar(locale);
    expect(region).toHaveTextContent(say('proposal.from.agent', undefined, locale));
    expect(region).toHaveTextContent(HOSTILE);
    expect(region.querySelector('img')).toBeNull();
    expect(region).toHaveTextContent(say('change.moved', { panel: 'terminal' }, locale));
    const toggle = await within(region).findByRole('button', {
      name: say('proposal.assumptions', { count: 1 }, locale),
    });
    await userEvent.click(toggle);
    expect(region).toHaveTextContent('FIXTURE left means before the list');
    for (const key of ['proposal.preview', 'proposal.apply', 'proposal.reject'] as const) {
      expect(button(region, key, locale)).toBeEnabled();
    }
    await waitFor(() => {
      expect(document.getElementById('live-region')).toHaveTextContent(
        say('proposal.announce', { summary: say('change.moved', { panel: 'terminal' }, locale) }, locale),
      );
    });
    expect(posts(rig)).toEqual([]);
    expect(rig.api.violations).toEqual([]);
  });

  it.each([
    ['disk', 'proposal.from.disk'],
    ['person', 'proposal.from.person'],
  ] as const)('names a %s proposal', async (source, key) => {
    renderPipeline({ snapshot: waiting({ source }) });
    expect(await bar()).toHaveTextContent(say(key));
  });

  it('applies what was shown with one call, and the bar is gone', async () => {
    const { rig } = renderPipeline({ snapshot: waiting() });
    await userEvent.click(await offeredApply(await bar()));
    await waitFor(() => {
      expect(noBar()).toBeNull();
    });
    expect(posts(rig).map((call) => [call.id, call.params, call.body])).toEqual([
      ['layoutProposalApply', { pid: PID }, { candidateHash: layoutHash(2) }],
    ]);
    expect(await screen.findByText(say('undo.applied'))).toBeInTheDocument();
    expect(rig.api.violations).toEqual([]);
  });

  it('rejects with one call and applies nothing', async () => {
    const { rig } = renderPipeline({ snapshot: waiting() });
    await userEvent.click(button(await bar(), 'proposal.reject'));
    await waitFor(() => {
      expect(noBar()).toBeNull();
    });
    expect(posts(rig).map((call) => [call.id, call.params])).toEqual([['layoutProposalReject', { pid: PID }]]);
    expect(screen.queryByText(say('undo.applied'))).toBeNull();
  });

  it('holds every button while an apply is in flight', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderPipeline({
      snapshot: waiting(),
      handlers: () => ({
        layoutProposalApply: async () => {
          await held;
          return makeMutationResponse(applied());
        },
      }),
    });
    const region = await bar();
    await userEvent.click(await offeredApply(region));
    await waitFor(() => {
      expect(region).toHaveAttribute('aria-busy', 'true');
    });
    for (const key of ['proposal.preview', 'proposal.apply', 'proposal.reject'] as const) {
      expect(button(region, key)).toBeDisabled();
    }
    release();
    await waitFor(() => {
      expect(noBar()).toBeNull();
    });
  });

  it('offers no Apply for a proposal made for an older layout', async () => {
    renderPipeline({ snapshot: waiting(), proposal: proposalOf({ status: 'stale' }) });
    const region = await bar();
    await waitFor(() => {
      expect(region).toHaveTextContent(say('proposal.stale'));
    });
    expect(button(region, 'proposal.apply')).toBeDisabled();
    expect(button(region, 'proposal.preview')).toBeEnabled();
    expect(button(region, 'proposal.reject')).toBeEnabled();
  });

  it('says a refused apply of a stale proposal, although the proposal no longer waits', async () => {
    renderPipeline({
      snapshot: waiting(),
      handlers: (world) => ({
        layoutProposalApply: () => {
          world.snapshot = makeLayoutSnapshot({ revision: 2 });
          return errorResponse('proposal_stale');
        },
      }),
    });
    await userEvent.click(await offeredApply(await bar()));
    expect(await screen.findByRole('alert')).toHaveTextContent(say('proposal.stale'));
    await waitFor(() => {
      expect(noBar()).toBeNull();
    });
  });

  it('shows the problems of an invalid proposal and offers no Apply', async () => {
    const findings = [1, 2, 3, 4].map((n) => ({
      severity: 'error' as const,
      code: 'config_invalid' as const,
      path: `/panels/fixture-${String(n)}`,
      message: `FIXTURE problem ${String(n)}`,
    }));
    renderPipeline({
      snapshot: waiting({ findings: { errors: 4, warnings: 0 }, candidateHash: null }),
      proposal: proposalOf({ doc: null, candidateHash: null, findings, source: 'disk' }),
    });
    const region = await bar();
    expect(region).toHaveTextContent(say('proposal.invalid', { count: 4 }));
    await waitFor(() => {
      expect(region).toHaveTextContent('/panels/fixture-3');
    });
    expect(within(region).getByText(/\/panels\/fixture-4/u)).not.toBeVisible();
    await userEvent.click(within(region).getByRole('button', { name: say('proposal.moreProblems', { count: 1 }) }));
    expect(within(region).getByText(/\/panels\/fixture-4/u)).toBeVisible();
    expect(button(region, 'proposal.apply')).toBeDisabled();
    expect(button(region, 'proposal.preview')).toBeDisabled();
    expect(button(region, 'proposal.reject')).toBeEnabled();
  });

  it('says a failed write and lets the same button try again', async () => {
    let tries = 0;
    const { rig } = renderPipeline({
      snapshot: waiting(),
      handlers: (world) => ({
        layoutProposalApply: () => {
          tries += 1;
          if (tries === 1) return errorResponse('internal_error');
          world.snapshot = applied();
          return makeMutationResponse(world.snapshot);
        },
      }),
    });
    const region = await bar();
    await userEvent.click(await offeredApply(region));
    expect(await screen.findByRole('alert')).toBeVisible();
    await waitFor(() => {
      expect(button(region, 'proposal.apply')).toBeEnabled();
    });
    await userEvent.click(button(region, 'proposal.apply'));
    await waitFor(() => {
      expect(noBar()).toBeNull();
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(rig.api.callsTo('layoutProposalApply')).toHaveLength(2);
  });

  it('locks the page when the write is refused for a missing session', async () => {
    let locked = false;
    renderPipeline({
      snapshot: waiting(),
      handlers: () => ({
        layoutProposalApply: () => {
          locked = true;
          return errorResponse('access_required');
        },
        authSession: () => ({ authenticated: !locked }),
      }),
    });
    await userEvent.click(await offeredApply(await bar()));
    await waitFor(() => {
      expect(noBar()).toBeNull();
    });
    expect(screen.queryByRole('button', { name: say('switcher.menu') })).toBeNull();
  });

  it('is not there while customization is off, and the menu turns it on', async () => {
    const off = makeLayoutSnapshot({ enabled: false, pending: pendingOf(), pendingCount: 1 });
    const { rig } = renderPipeline({
      snapshot: off,
      handlers: (world) => ({
        layoutSettings: () => {
          world.snapshot = makeLayoutSnapshot({ revision: 2 });
          return { snapshot: world.snapshot };
        },
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: say('switcher.menu') }));
    expect(noBar()).toBeNull();
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    expect(rig.api.callsTo('layoutList')).toHaveLength(0);
    await userEvent.click(screen.getByRole('menuitem', { name: say('switcher.enable') }));
    await waitFor(() => {
      expect(posts(rig).map((call) => [call.id, call.body])).toEqual([['layoutSettings', { enabled: true }]]);
    });
  });
});

describe('LH-23 the preview', () => {
  it('draws frames for the terminal, opens no socket and writes nothing until Exit', async () => {
    const { rig, search } = renderPipeline({ snapshot: waiting() });
    await live(rig);
    await userEvent.click(button(await bar(), 'proposal.preview'));
    const preview = await banner();
    expect(search()).toContain(`preview=${PID}`);
    await waitFor(() => {
      expect(openSockets(rig)).toHaveLength(0);
    });
    const opened = rig.fake.sockets.instances.length;
    expect(screen.getAllByText(say('inert.body')).length).toBeGreaterThan(0);
    expect(document.querySelector('.terminal-view')).toBeNull();
    // nor does the host offer what the frame of the project list cannot
    expect(document.querySelector('.lhost-chrome > button')).toBeNull();
    expect(noBar()).toBeNull();
    expect(preview).toHaveTextContent(say('preview.body'));
    expect(rig.fake.sockets.instances).toHaveLength(opened);
    expect(posts(rig)).toEqual([]);

    await userEvent.click(button(preview, 'preview.exit'));
    expect(search()).not.toContain('preview=');
    await waitFor(() => {
      expect(openSockets(rig)).toHaveLength(1);
    });
    const region = await bar();
    expect(button(region, 'proposal.preview')).toHaveFocus();
    expect(posts(rig)).toEqual([]);
  });

  it('opens no socket at all when the page is loaded with the preview in its address', async () => {
    const { rig } = renderPipeline({ snapshot: waiting(), route: `/?session=fixture-term-1&preview=${PID}` });
    await banner();
    await waitFor(() => {
      expect(screen.getAllByText(say('inert.body')).length).toBeGreaterThan(0);
    });
    await waitFor(() => {
      expect(rig.api.callsTo('terminalState').length).toBeGreaterThan(0);
    });
    expect(rig.fake.sockets.instances).toHaveLength(0);
    expect(posts(rig)).toEqual([]);
    // a preview is never reported
    expect(rig.api.callsTo('layoutReportPost')).toEqual([]);
  });

  it('applies from the banner with the candidate that was shown, and leaves the preview', async () => {
    const { rig, search } = renderPipeline({ snapshot: waiting(), route: `/?preview=${PID}` });
    const preview = await banner();
    await waitFor(() => {
      expect(button(preview, 'proposal.apply')).toBeEnabled();
    });
    await userEvent.click(button(preview, 'proposal.apply'));
    expect(await screen.findByText(say('undo.applied'))).toBeInTheDocument();
    await waitFor(() => {
      expect(search()).not.toContain('preview=');
    });
    expect(posts(rig).map((call) => [call.id, call.body])).toEqual([
      ['layoutProposalApply', { candidateHash: layoutHash(2) }],
    ]);
  });

  it('rejects from the banner and leaves the preview', async () => {
    const { rig, search } = renderPipeline({ snapshot: waiting(), route: `/?preview=${PID}` });
    const preview = await banner();
    await waitFor(() => {
      expect(button(preview, 'proposal.reject')).toBeEnabled();
    });
    await userEvent.click(button(preview, 'proposal.reject'));
    await waitFor(() => {
      expect(search()).not.toContain('preview=');
    });
    expect(posts(rig).map((call) => call.id)).toEqual(['layoutProposalReject']);
  });

  it('says that a proposal which is gone is not available, and stays inert until Exit', async () => {
    const { rig } = renderPipeline({
      route: `/?session=fixture-term-1&preview=${proposalId(9)}`,
      handlers: () => ({ layoutProposalGet: () => errorResponse('proposal_not_found') }),
    });
    const preview = await banner();
    await waitFor(() => {
      expect(preview).toHaveTextContent(say('preview.unavailable'));
    });
    expect(within(preview).queryByRole('button', { name: say('proposal.apply') })).toBeNull();
    expect(rig.fake.sockets.instances).toHaveLength(0);
    await userEvent.click(button(preview, 'preview.exit'));
    await live(rig);
  });

  it('takes no focus for a later proposal after the exit of a preview that left nothing waiting', async () => {
    const { rig, world, poll } = renderPipeline({
      route: `/?session=fixture-term-1&preview=${proposalId(9)}`,
      handlers: () => ({ layoutProposalGet: () => errorResponse('proposal_not_found') }),
    });
    const preview = await banner();
    await screen.findByRole('button', { name: say('switcher.menu') });
    await userEvent.click(button(preview, 'preview.exit'));
    await live(rig);
    expect(noBar()).toBeNull();

    world.snapshot = makeLayoutSnapshot({ revision: 2, pending: pendingOf(), pendingCount: 1 });
    await poll();
    expect(button(await bar(), 'proposal.preview')).not.toHaveFocus();
  });

  it('ignores a parameter that is no id and asks for no proposal', async () => {
    const { rig } = renderPipeline({ route: '/?session=fixture-term-1&preview=..%2Fx' });
    await live(rig);
    expect(screen.queryByRole('region', { name: say('preview.region') })).toBeNull();
    expect(rig.api.callsTo('layoutProposalGet')).toEqual([]);
    expect(previewPidOf('a'.repeat(5))).toBeNull();
    expect(previewPidOf('a'.repeat(65))).toBeNull();
    expect(previewPidOf('p-0000000a')).toBe('p-0000000a');
  });
});

describe('CAW-222 the preview banner says what Apply consents to', () => {
  function withDataPanel(): LayoutDocument {
    const config = EXAMPLE_DATA_PANELS.find((one) => one.id === 'agents-table')?.config;
    const result = applyOps(
      DEFAULT_LAYOUT,
      [{ op: 'add', use: 'caw.data', id: 'agents', side: 'bottom', config: config as never }],
      catalogueFromDefinitions(BUILTIN_PANELS),
    );
    if (!result.ok) throw new Error(`the test ops were refused: ${JSON.stringify(result)}`);
    return result.doc;
  }

  const changes: Proposal['changes'] = [{ kind: 'added', panel: 'agents' }];

  /** The lines a person reads before Apply: what is assumed, permitted and read. */
  async function consentOf(region: HTMLElement): Promise<string[]> {
    await userEvent.click(
      await within(region).findByRole('button', { name: say('proposal.assumptions', { count: 1 }) }),
    );
    expect(within(region).getByText(say('proposal.permissions'))).toBeVisible();
    expect(within(region).getByRole('list', { name: say('proposal.data.list') })).toBeVisible();
    return within(region)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
  }

  it('shows the same lines as the proposal bar, and Apply sends the candidate they describe', async () => {
    const { rig } = renderPipeline({
      snapshot: waiting({ changes }),
      proposal: proposalOf({ doc: withDataPanel(), changes, permissions: ['FIXTURE a permission'] }),
    });
    const region = await bar();
    const listed = await consentOf(region);
    expect(listed).toHaveLength(3);
    await userEvent.click(button(region, 'proposal.preview'));
    const preview = await banner();
    await waitFor(() => {
      expect(button(preview, 'proposal.apply')).toBeEnabled();
    });
    expect(await consentOf(preview)).toEqual(listed);
    await userEvent.click(button(preview, 'proposal.apply'));
    expect(await screen.findByText(say('undo.applied'))).toBeInTheDocument();
    expect(posts(rig).map((call) => [call.id, call.body])).toEqual([
      ['layoutProposalApply', { candidateHash: layoutHash(2) }],
    ]);
  });
});

describe('LH-23 the undo notice', () => {
  function notice(handlers: FakeHandlers = {}) {
    const rig = workspaceRig({ handlers });
    const done = vi.fn();
    renderWithIntl(<UndoNotice hash={layoutHash(2)} onDone={done} />, {
      api: rig.api,
      instance: makeInstance({ kind: 'user' }),
      prefsStore: rig.prefsStore,
      locale: 'en',
      wrap: rig.wrap,
    });
    return { rig, done };
  }

  it('removes itself after 30 s and not before', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { done } = notice();
    expect(screen.getByRole('status', { name: say('undo.region') })).toHaveTextContent(say('undo.applied'));
    act(() => {
      vi.advanceTimersByTime(UNDO_NOTICE_MS - 1);
    });
    expect(done).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(done).toHaveBeenCalledOnce();
    expect(UNDO_NOTICE_MS).toBe(30_000);
  });

  it('undoes the change of the hash that the apply produced', async () => {
    const { rig, done } = notice({ layoutUndo: () => makeMutationResponse(makeLayoutSnapshot({ revision: 3 })) });
    await userEvent.click(screen.getByRole('button', { name: say('undo.button') }));
    await waitFor(() => {
      expect(done).toHaveBeenCalledOnce();
    });
    expect(posts(rig).map((call) => [call.id, call.body])).toEqual([['layoutUndo', { baseHash: layoutHash(2) }]]);
    expect(rig.api.violations).toEqual([]);
  });

  it('says that nothing was undone when the layout changed again', async () => {
    const { done } = notice({ layoutUndo: () => errorResponse('layout_stale') });
    await userEvent.click(screen.getByRole('button', { name: say('undo.button') }));
    expect(await screen.findByText(say('undo.stale'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: say('undo.button') })).toBeNull();
    expect(done).not.toHaveBeenCalled();
  });
});

describe('the layout menu', () => {
  const twoLayouts = () => {
    const [base] = makeLayoutList().layouts;
    if (base === undefined) throw new Error('the fixture list is empty');
    return {
      layouts: [
        { ...base, id: 'focus', builtin: false, file: true, active: false, title: 'FIXTURE focus' },
        base,
        { ...base, id: 'broken', builtin: false, file: true, active: false, state: 'invalid' as const },
      ],
    };
  };

  async function open(options: Options = {}) {
    const rendered = renderPipeline({
      snapshot: makeLayoutSnapshot({ canUndo: true }),
      ...options,
      handlers: (world) => ({
        layoutList: twoLayouts,
        layoutSwitch: () => makeMutationResponse(world.snapshot),
        layoutUndo: () => makeMutationResponse(world.snapshot),
        layoutReset: () => makeMutationResponse(world.snapshot),
        layoutSettings: () => ({ snapshot: world.snapshot }),
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: say('switcher.menu') }));
    await screen.findByRole('menuitemradio', { name: 'FIXTURE focus' });
    return rendered;
  }

  it('lists the usable layouts, the built-in ones first, with the applied one checked, and switches', async () => {
    const { rig } = await open();
    const radios = screen.getAllByRole('menuitemradio');
    expect(radios).toHaveLength(2);
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(radios[1]).toHaveAccessibleName('FIXTURE focus');
    const [active, other] = radios;
    if (active === undefined || other === undefined) throw new Error('two layouts are listed');
    await userEvent.click(active);
    await userEvent.click(other);
    await waitFor(() => {
      expect(posts(rig).map((call) => [call.id, call.body])).toEqual([['layoutSwitch', { id: 'focus' }]]);
    });
    expect(rig.api.violations).toEqual([]);
  });

  it('undoes the last change of the layout that is shown', async () => {
    const { rig } = await open();
    await userEvent.click(screen.getByRole('menuitem', { name: say('switcher.undo') }));
    await waitFor(() => {
      expect(posts(rig).map((call) => [call.id, call.body])).toEqual([['layoutUndo', { baseHash: layoutHash(1) }]]);
    });
  });

  it('asks before it resets to the built-in layout', async () => {
    const { rig } = await open();
    await userEvent.click(screen.getByRole('menuitem', { name: say('switcher.reset') }));
    expect(posts(rig)).toEqual([]);
    const dialog = screen.getByRole('dialog', { name: say('reset.title') });
    await userEvent.click(within(dialog).getByRole('button', { name: say('reset.confirm') }));
    await waitFor(() => {
      expect(posts(rig).map((call) => [call.id, call.body])).toEqual([['layoutReset', { id: DEFAULT_LAYOUT.id }]]);
    });
  });

  // the file of the applied built-in was edited into something unusable: reset is the only way back in the browser
  it.each(['invalid', 'newer'] as const)('offers the reset although the applied built-in is %s', async (broken) => {
    const { rig } = renderPipeline({
      handlers: (world) => ({
        layoutList: () => ({
          layouts: twoLayouts().layouts.map((entry) => (entry.builtin ? { ...entry, state: broken } : entry)),
        }),
        layoutReset: () => makeMutationResponse(world.snapshot),
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: say('switcher.menu') }));
    // the list has answered; the unusable file is still not one to switch to
    await screen.findByRole('menuitemradio', { name: 'FIXTURE focus' });
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1);
    await userEvent.click(screen.getByRole('menuitem', { name: say('switcher.reset') }));
    const dialog = screen.getByRole('dialog', { name: say('reset.title') });
    await userEvent.click(within(dialog).getByRole('button', { name: say('reset.confirm') }));
    await waitFor(() => {
      expect(posts(rig).map((call) => [call.id, call.body])).toEqual([['layoutReset', { id: DEFAULT_LAYOUT.id }]]);
    });
  });

  it('offers the reset of a built-in while the list of layouts has no answer', async () => {
    renderPipeline({ handlers: () => ({ layoutList: () => new Promise<never>(() => undefined) }) });
    await userEvent.click(await screen.findByRole('button', { name: say('switcher.menu') }));
    expect(screen.getByRole('menuitem', { name: say('switcher.reset') })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio')).toBeNull();
  });

  it('turns customization off', async () => {
    const { rig } = await open();
    await userEvent.click(screen.getByRole('menuitem', { name: say('switcher.disable') }));
    await waitFor(() => {
      expect(posts(rig).map((call) => [call.id, call.body])).toEqual([['layoutSettings', { enabled: false }]]);
    });
  });

  it('offers no undo where there is nothing to undo', async () => {
    await open({ snapshot: makeLayoutSnapshot({ canUndo: false }) });
    expect(screen.queryByRole('menuitem', { name: say('switcher.undo') })).toBeNull();
  });
});
