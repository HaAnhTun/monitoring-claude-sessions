// `renderPanel(Component, { config, host })`: a panel under a real panel host whose effects are recorded, with the providers of
// `renderWithIntl` (so `locale`, `api` and `instance` work as there).
import type { RenderResult } from '@testing-library/react';
import type { ComponentType } from 'react';

import { createPanelHost, PanelHostContext, type PanelHostParts } from '../layout-host/host-context.ts';
import { createPanelStateStore } from '../layout-host/panel-state.ts';
import type { PanelViewStatus } from '../lib/panel-status.ts';
import type { PanelHost, PanelProps } from '../panels-registry/types.ts';
import { renderWithIntl, type RenderEnv, type RenderOptions } from './render.tsx';

export interface HostRecord {
  readonly statuses: PanelViewStatus[];
  readonly announced: string[];
  readonly logged: string[];
  readonly sessions: string[];
  readonly pages: string[];
  /** The handles that are registered now. */
  readonly handles: Set<{ focus: () => void; scrollToLatest?: () => void }>;
}

/** A panel host of the instance `one` (or of `overrides.instanceId`): visible, not compact, with a fresh state store. */
export function createTestHost(overrides: Partial<PanelHostParts> = {}): { host: PanelHost; record: HostRecord } {
  const record: HostRecord = {
    statuses: [],
    announced: [],
    logged: [],
    sessions: [],
    pages: [],
    handles: new Set(),
  };
  const instanceId = overrides.instanceId ?? 'one';
  const host = createPanelHost({
    instanceId,
    size: { width: 480, height: 320, compact: false },
    visible: true,
    inert: false,
    headingLevel: 2,
    domId: `lhost-${instanceId}`,
    context: { session: { selected: null }, folder: null },
    state: createPanelStateStore(),
    setStatus: (status) => {
      record.statuses.push(status);
    },
    navigate: {
      toSession: (id) => {
        record.sessions.push(id);
      },
      toPage: (page) => {
        record.pages.push(page);
      },
    },
    registerHandle: (handle) => {
      record.handles.add(handle);
      return () => {
        record.handles.delete(handle);
      };
    },
    announce: (text) => {
      record.announced.push(text);
    },
    log: (code) => {
      record.logged.push(code);
    },
    ...overrides,
  });
  return { host, record };
}

export interface RenderPanelOptions<C extends object> extends RenderOptions {
  config: C;
  instanceId?: string;
  /** Parts of the host that differ from those of `createTestHost`; pass one `state` to two renders to share their state. */
  host?: Partial<PanelHostParts>;
}

export function renderPanel<C extends object>(
  Component: ComponentType<PanelProps<C>>,
  { config, instanceId = 'one', host: overrides = {}, ...options }: RenderPanelOptions<C>,
): RenderResult & RenderEnv & { host: PanelHost; record: HostRecord } {
  const { host, record } = createTestHost({ instanceId, ...overrides });
  const view = renderWithIntl(<Component instanceId={instanceId} config={config} host={host} />, {
    ...options,
    wrap: (children) => (
      <PanelHostContext value={host}>{options.wrap === undefined ? children : options.wrap(children)}</PanelHostContext>
    ),
  });
  return Object.assign(view, { host, record });
}
