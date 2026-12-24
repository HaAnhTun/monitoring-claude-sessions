// The six workspace panels of a real instance through the web's own panel hook (CAW-173, 04 5.2, 06 3.3): `usePanel` asks
// the route, checks the answer against the registry schema and refuses another panel's answer, and the page words what it got
// with `lib/panel-status.ts`. One instance has every panel on; a second one has two switched off and no chain log.
// the DOM of the rendered hook: this import stays first
import './helpers/dom.ts';

import { PANEL_KEYS, routes, type PanelKey, type PanelResponse } from '@mcs/shared';
import { killAllTracked, waitFor } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { usePanel } from '../src/data/hooks/usePanel.ts';
import { isPanelDisabled, toPanelViewStatus } from '../src/lib/panel-status.ts';
import { startDemoInstance, type DemoInstance } from './helpers/instance.ts';
import { renderHook } from './helpers/render-hook.ts';

const WAIT_MS = 30_000;
const DISABLED: readonly PanelKey[] = ['git', 'logs'];

let full: DemoInstance;
let reduced: DemoInstance;
const started: DemoInstance[] = [];

beforeAll(async () => {
  full = await startDemoInstance();
  started.push(full);
  reduced = await startDemoInstance({ disabledPanels: DISABLED, withoutChainLog: true });
  started.push(reduced);
}, 240_000);

afterAll(async () => {
  try {
    for (const instance of started.splice(0)) await instance.stop();
  } finally {
    await killAllTracked();
  }
}, 120_000);

const instanceOf = (demo: DemoInstance) => demo.api.get('instance', routes.instance.path, routes.instance.response);

/** The panel hook of the Overview, expanded, against one instance. */
async function panelHook<K extends PanelKey>(demo: DemoInstance, key: K) {
  const { instanceId } = await instanceOf(demo);
  return renderHook(() => usePanel(key, { expanded: true }), { api: demo.api, iid: instanceId });
}

/** The first answer of the hook that `accept` takes; it asks again until then, as the poll of the page would. */
async function panelAnswer<K extends PanelKey>(
  demo: DemoInstance,
  key: K,
  accept: (response: PanelResponse<K>) => boolean = () => true,
): Promise<PanelResponse<K>> {
  const hook = await panelHook(demo, key);
  try {
    return await waitFor(
      () => {
        const query = hook.current();
        if (query === undefined) return undefined;
        if (query.error !== null) throw query.error;
        if (query.data !== undefined && accept(query.data)) return query.data;
        if (!query.isFetching) void query.refetch();
        return undefined;
      },
      { what: `the ${key} panel`, timeoutMs: WAIT_MS, intervalMs: 100 },
    );
  } finally {
    hook.unmount();
  }
}

const viewOf = (response: PanelResponse) =>
  toPanelViewStatus(
    { data: response, error: null, isFetching: false, dataUpdatedAt: Date.now() },
    Date.now(),
    Number.POSITIVE_INFINITY,
  );

describe('the panels of a real instance through usePanel', { timeout: 90_000 }, () => {
  it.each(PANEL_KEYS)('parses the %s panel', async (key) => {
    const response = await panelAnswer(full, key);
    expect(response.key).toBe(key);
    expect(response.status).not.toBe('error');
    expect(response.data).not.toBeNull();
    expect(response.sources.length).toBeGreaterThan(0);
  });

  it('reports the memory of this machine as a positive part of the total', async () => {
    const response = await panelAnswer(full, 'machine', (answer) => typeof answer.data?.freeGb === 'number');
    const free = response.data?.freeGb ?? 0;
    const total = response.data?.totalGb ?? 0;
    // no value of the machine is printed by a failure
    expect(free > 0).toBe(true);
    expect(free <= total).toBe(true);
  });

  it.each(DISABLED)('treats the disabled %s panel as absent', async (key) => {
    expect((await instanceOf(reduced)).panels[key]).toBe(false);
    const hook = await panelHook(reduced, key);
    try {
      const failed = await waitFor(() => (hook.current()?.isError === true ? hook.current() : undefined), {
        what: `the refusal of the ${key} panel`,
        timeoutMs: WAIT_MS,
      });
      expect(failed.error).toMatchObject({ info: { status: 404, code: 'panel_disabled' } });
      expect(isPanelDisabled(failed.error)).toBe(true);
      // asked once: a disabled panel is not retried
      expect(failed.failureCount).toBe(1);
      expect(failed.data).toBeUndefined();
    } finally {
      hook.unmount();
    }
  });

  it('shows a partial answer with the note of the source that has a problem', async () => {
    const response = await panelAnswer(reduced, 'attempts', (answer) => answer.status === 'partial');
    const view = viewOf(response);
    expect(view.kind).toBe('partial');
    const notes = view.kind === 'partial' ? view.notes.map((note) => note.text) : [];
    expect(notes).toEqual(['attempts: unavailable, the chain log file is missing; the stored rows are shown']);
  });
});
