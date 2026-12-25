// What the `layout` and `customize` commands need from the customization store and the running app (ADR 0129). `real-ops.ts`
// binds it to the engine; a test passes a scripted one. The port has no apply, undo, reset or switch: those are the person's
// gestures in the browser, and the command line has no session credential.
import type { OpContext } from '@mcs/engine';
import type { LayoutListEntry, ProposeInput, ProposeResult } from '@mcs/engine/customize';
import {
  BUILTIN_PANELS,
  catalogueFromDefinitions,
  type ClientReport,
  type Finding,
  type LayoutDocument,
  type Proposal,
} from '@mcs/shared/layout';

/** The panel types a layout is judged against: the ones the app itself uses. */
export const PANEL_TYPES = catalogueFromDefinitions(BUILTIN_PANELS);

export interface AppliedLayout {
  readonly id: string;
  readonly hash: string;
  readonly seq: number;
  /** `fallback`: the files could not be used, so an earlier revision or the built-in is served. */
  readonly source: 'builtin' | 'revision' | 'fallback';
  readonly document: LayoutDocument;
  readonly appliedAt: string | null;
  /** Who applied it, or `builtin` when nothing was applied. */
  readonly by: string;
}

export interface LayoutState {
  /** The customization folder. */
  readonly home: string;
  readonly applied: AppliedLayout;
  readonly load: { readonly ok: boolean; readonly code: string | null };
  /** The switch that turns layout customization on. */
  readonly enabled: boolean;
  /** The built-ins and the layout files. */
  readonly layouts: readonly LayoutListEntry[];
  /** The proposals that wait, the newest first. */
  readonly pending: readonly Proposal[];
  /** The file of the applied layout holds something else than what is applied. */
  readonly driftOnDisk: boolean;
}

export interface InstanceState {
  readonly initialized: boolean;
  readonly running: boolean;
  /** The plain loopback address, never one with a code. */
  readonly url: string | null;
  /** The browsers that reported in the last two minutes; `null` when nobody can say. */
  readonly viewers: number | null;
  /** The bound slots (names only, never a session); `null` when nobody can say. */
  readonly boundSlots: readonly string[] | null;
}

/** A layout by its id: a file of the layouts folder, else the built-in. */
export type LayoutFile =
  | { readonly kind: 'ok'; readonly origin: 'file' | 'builtin'; readonly document: LayoutDocument }
  | { readonly kind: 'invalid'; readonly findings: readonly Finding[] }
  | { readonly kind: 'absent' };

/** The newest report of each browser, as the running app holds it in memory. */
export type ReportRead =
  | { readonly running: false }
  | {
      readonly running: true;
      /** The hash of the applied layout, as the app serves it. */
      readonly hash: string;
      readonly clients: readonly ClientReport[];
    };

export interface LayoutOps {
  /** Reads the store; writes nothing. */
  state(ctx: OpContext): Promise<LayoutState>;
  /** Looks at the app; starts nothing. */
  instance(ctx: OpContext): Promise<InstanceState>;
  /** Reads one layout; writes nothing. */
  read(ctx: OpContext, id: string): Promise<LayoutFile>;
  /** Stages a change that waits for the person; applies nothing. Makes the app folder when there is none. */
  propose(ctx: OpContext, input: ProposeInput): Promise<ProposeResult>;
  /** One proposal as it is now, whatever its status; writes nothing. */
  proposal(ctx: OpContext, id: string): Promise<Proposal | null>;
  /** Every proposal the store keeps, the newest first; writes nothing. */
  proposals(ctx: OpContext): Promise<readonly Proposal[]>;
  /** What the browsers rendered: one reader GET of the running app. */
  reports(ctx: OpContext): Promise<ReportRead>;
}
