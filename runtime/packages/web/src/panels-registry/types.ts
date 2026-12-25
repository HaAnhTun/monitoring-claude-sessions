// The types of the panel registry (ADR 0124). `PanelHost` is the whole interface a built-in panel learns; the layout host
// implements it. Data does not come through it: a panel calls the data hooks.
import type { PanelDefinition } from '@mcs/shared/layout';
import type { ComponentType } from 'react';

import type { PageKey } from '../app/routes.tsx';
import type { PanelViewStatus } from '../lib/panel-status.ts';

export interface PanelWebOptions {
  /** `frame`: the host draws the card, the heading and the status line. `bare`: the panel draws its own card and heading. */
  readonly chrome: 'frame' | 'bare';
  /** `inert`: a preview of a proposed layout never loads the module, the host draws a labelled frame. Default `live`. */
  readonly preview?: 'live' | 'inert';
}

export interface PanelHost {
  readonly instanceId: string;
  readonly size: { readonly width: number; readonly height: number; readonly compact: boolean };
  /** A hidden panel is unmounted, so a mounted one reads `true` unless the host says otherwise. */
  readonly visible: boolean;
  readonly inert: boolean;
  /** 1 only for the panel that owns the heading of the page. */
  readonly headingLevel: 1 | 2;
  /** `terminal` for the first terminal (the skip link), `lhost-<instanceId>` otherwise. */
  readonly domId: string;
  /** The two values panels share. Read only. */
  readonly context: { readonly session: { readonly selected: string | null }; readonly folder: string | null };
  /** State of the instance that survives a tab switch and a move, and is gone on reload. */
  readonly usePanelState: <T>(key: string, initial: T) => readonly [T, (next: T) => void];
  readonly setStatus: (status: PanelViewStatus) => void;
  readonly navigate: {
    readonly toSession: (id: string) => void;
    readonly toPage: (page: PageKey) => void;
  };
  /** Lets the host give focus back to the panel. Returns the removal. */
  readonly registerHandle: (handle: { focus: () => void; scrollToLatest?: () => void }) => () => void;
  /** The one live region of the app. */
  readonly announce: (text: string) => void;
  /** A code only, never content. */
  readonly log: (code: string) => void;
}

export interface PanelProps<C extends object = Record<string, unknown>> {
  readonly instanceId: string;
  /** Validated against the fields of the definition, defaults filled. */
  readonly config: Readonly<C>;
  readonly host: PanelHost;
}

/** The top type: a component of any `PanelProps<C>` is assignable to it. */
export type PanelComponent = ComponentType<PanelProps<never>>;
export interface PanelModule {
  readonly default: PanelComponent;
}

export interface PanelRegistration {
  /** `caw.monitor`. */
  readonly type: string;
  readonly definition: PanelDefinition;
  readonly web: PanelWebOptions;
  /** The lazy chunk of the panel. */
  readonly load: () => Promise<PanelModule>;
}

export interface PanelRegistry {
  readonly get: (type: string) => PanelRegistration | undefined;
  /** Sorted by type. */
  readonly list: () => readonly PanelRegistration[];
}
