// LH-17 (ADR 0126): whatever a layout does, it only places panels. Seeded sequences of operations, apply, undo and switch run
// against one mounted host: no step creates, stops or resumes a terminal or writes anything, and at no step is there more than
// one open socket of a session or more than two in all.
import { DEFAULT_LAYOUT, type LayoutDocument } from '@mcs/shared/layout';
import { createFuzzRng, fuzzLayout, randomLayout } from '@mcs/testkit/layout-fuzz';
import { act, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkspaceSessionContext } from '../pages/workspace/WorkspaceSessionContext.tsx';
import { stubTerminalGates } from '../test/fake-terminal.ts';
import { makeInstance } from '../test/fixtures/index.ts';
import { renderWithIntl } from '../test/render.tsx';
import { workspaceRig } from '../test/workspace-rig.tsx';
import { createCrashLedger } from './crash-ledger.ts';
import { MAX_VISIBLE_TERMINALS } from './constants.ts';
import type { LayoutCandidate } from './layout-source.ts';
import { LayoutHost } from './LayoutHost.tsx';
import { createPanelStateStore } from './panel-state.ts';

const SEQUENCES = 200;
const OPERATIONS = 4;

beforeEach(() => {
  stubTerminalGates();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LH-17 fuzz of the host', () => {
  it(`calls no process route and keeps the sockets in bounds over ${String(SEQUENCES)} sequences`, async () => {
    const rig = workspaceRig();
    const ledger = createCrashLedger();
    const state = createPanelStateStore();
    let setDocument: (next: LayoutDocument) => void = () => undefined;
    function Host() {
      const session = useWorkspaceSessionContext();
      const [source, setSource] = useState<LayoutCandidate>({ document: DEFAULT_LAYOUT, origin: 'server' });
      useEffect(() => {
        setDocument = (document) => {
          setSource({ document, origin: 'server' });
        };
      }, []);
      return (
        <LayoutHost
          context={{ session: session.selected, folder: session.folder }}
          source={source}
          ledger={ledger}
          state={state}
        />
      );
    }
    const view = renderWithIntl(
      <rig.Session>
        <Host />
      </rig.Session>,
      {
        api: rig.api,
        instance: makeInstance({ kind: 'user' }),
        prefsStore: rig.prefsStore,
        route: '/?session=fixture-term-1',
        wrap: rig.wrap,
      },
    );
    const open = () => rig.fake.sockets.instances.filter((socket) => !socket.closed);
    await waitFor(() => {
      expect(open()).toHaveLength(1);
    });

    let drawn = 0;
    let terminals = 0;
    const apply = (document: LayoutDocument) => {
      act(() => {
        setDocument(document);
      });
      drawn += 1;
      const urls = open().map((socket) => socket.url);
      expect(urls.length).toBeLessThanOrEqual(MAX_VISIBLE_TERMINALS);
      expect(new Set(urls).size).toBe(urls.length);
      terminals = Math.max(terminals, urls.length);
    };

    for (let seed = 1; seed <= SEQUENCES; seed += 1) {
      const rng = createFuzzRng(seed);
      const history: LayoutDocument[] = [DEFAULT_LAYOUT];
      apply(DEFAULT_LAYOUT);
      for (const { result } of fuzzLayout(seed, OPERATIONS)) {
        if (result.ok) {
          history.push(result.doc);
          apply(result.doc);
        }
        // undo: back to the revision before; switch: to another layout altogether
        if (rng.chance(0.2) && history.length > 1) {
          history.pop();
          apply(history.at(-1) ?? DEFAULT_LAYOUT);
        }
        if (rng.chance(0.1)) apply(randomLayout(rng.int(1_000), OPERATIONS));
      }
    }

    // the sequences did something: many documents were drawn, and a terminal was among them
    expect(drawn).toBeGreaterThan(SEQUENCES * 2);
    expect(terminals).toBe(1);
    apply(DEFAULT_LAYOUT);
    await waitFor(() => {
      expect(view.container.querySelector('.terminal-view')).not.toBeNull();
    });
    expect(rig.api.calls.filter((call) => call.method !== 'GET')).toEqual([]);
    for (const id of ['terminalCreateSession', 'terminalKillSession', 'terminalResume'] as const) {
      expect(rig.api.callsTo(id)).toEqual([]);
    }
    expect(rig.api.violations).toEqual([]);
  }, 300_000);
});
