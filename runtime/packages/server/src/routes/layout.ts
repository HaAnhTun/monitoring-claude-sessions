// The sixteen layout routes (ADR 0123) over the customization store of the engine (ADR 0121, 0122). Mounted for the user
// instance only (the boot code does that). The store has no actor: what these routes change is what a person does in the
// browser behind the session cookie, and the command line reaches the reader GETs only.
//   - A layout never touches a process (invariant I1): this module imports no terminal module. Of the sessions it sees their
//     live names and nothing else (`LiveSessionNames`), to bind a slot to one that runs and to drop one that ended.
//   - A session name is answered by the two slot reads and writes of the session tier only; the snapshot says that a slot is
//     bound, never by which session.
//   - While customization is off, every write but the switch itself is refused; the reads answer, so a browser learns it.
//   - `CustomizeError` is turned into a code of the catalogue here. `state_unwritable` is a failure of the machine and
//     `proposal_limit` cannot come from a route, so both stay an internal error that the adapter records with a code only.
//   - Logging: none. A document, a request text or a session name never reaches a log line or an error message.
import { matchesEtag, pendingSummaryOf, type CustomizeStore, type MutationResult } from '@mcs/engine/customize';
import { layoutRoutes, type ErrorCode, type ErrorDetail } from '@mcs/shared';
import { FINDINGS_MAX, PROPOSALS_KEEP, matchHash, type MutationResponse } from '@mcs/shared/layout';

import { ApiError } from '../errors.ts';
import { registerRoute, type RouteModule } from '../route-adapter.ts';

/** What the routes use of the store: its reads, the changes of a person, the slot table and the render reports. */
export type LayoutStorePort = Pick<
  CustomizeStore,
  | 'snapshot'
  | 'response'
  | 'layouts'
  | 'proposals'
  | 'proposal'
  | 'applyOps'
  | 'switchTo'
  | 'undo'
  | 'reset'
  | 'applyProposal'
  | 'rejectProposal'
  | 'updateSettings'
  | 'slots'
  | 'postReport'
  | 'reports'
>;

/** The names of the terminal sessions that run now: all these routes see of the terminals, and they only read it. */
export interface LiveSessionNames {
  names(): readonly string[];
  /** Calls `listener` when a session starts or ends; returns what ends the calls. */
  onChange(listener: () => void): () => void;
}

export interface LayoutRoutesOptions {
  readonly store: LayoutStorePort;
  readonly sessions: LiveSessionNames;
}

/** `details` of a `layout_invalid`: at most this many findings, each as the place and the code, never a value. */
const MAX_DETAILS = 10;

function detailsOf(findings: unknown): ErrorDetail[] {
  if (!Array.isArray(findings)) return [];
  return findings.slice(0, MAX_DETAILS).flatMap((finding: unknown) => {
    if (typeof finding !== 'object' || finding === null) return [];
    const path: unknown = Reflect.get(finding, 'path');
    const issue: unknown = Reflect.get(finding, 'code');
    return typeof path === 'string' && typeof issue === 'string' ? [{ path, issue }] : [];
  });
}

/** The codes of the store that the catalogue has under the same name. */
const SAME_CODES = [
  'layout_disabled',
  'layout_not_found',
  'layout_stale',
  'proposal_not_found',
  'proposal_stale',
  'layout_busy',
] as const satisfies readonly ErrorCode[];

/** The API error of a `CustomizeError`, recognised by its name so that source and build copies both map; else `null`. */
function apiErrorOf(error: unknown): ApiError | null {
  if (!(error instanceof Error) || error.name !== 'CustomizeError') return null;
  const code: unknown = Reflect.get(error, 'code');
  const same = SAME_CODES.find((candidate) => candidate === code);
  if (same !== undefined) return new ApiError(same, { cause: error });
  if (code === 'layout_invalid') {
    return new ApiError('layout_invalid', { details: detailsOf(Reflect.get(error, 'findings')), cause: error });
  }
  // a file of a newer version is never written over
  if (code === 'schema_newer') {
    return new ApiError('layout_invalid', { details: [{ path: '', issue: 'schema_newer' }], cause: error });
  }
  if (code === 'slots_full') {
    return new ApiError('validation_failed', { details: [{ path: '', issue: 'slots_full' }], cause: error });
  }
  return null;
}

/** Runs a call of the store; anything that is not a refusal of it is rethrown untouched and becomes `internal_error`. */
async function answering<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    throw apiErrorOf(error) ?? error;
  }
}

/** The module that mounts the sixteen routes of `layoutRoutes`. */
export function createLayoutRoutes(options: LayoutRoutesOptions): RouteModule {
  const { store, sessions } = options;

  const snapshot = () => store.response().body;
  const requireEnabled = (): void => {
    if (!store.snapshot().enabled) throw new ApiError('layout_disabled');
  };
  /** Drops the bindings of sessions that ended. */
  const sweep = (): void => {
    store.slots.sweep(sessions.names());
  };
  const slots = () => ({ ...store.slots.snapshot() });
  const mutation = async (work: () => Promise<MutationResult>): Promise<MutationResponse> => {
    requireEnabled();
    const { applied, unchanged, warnings } = await answering(work);
    return {
      applied,
      ...(unchanged ? { unchanged } : {}),
      snapshot: snapshot(),
      findings: warnings.slice(0, FINDINGS_MAX),
    };
  };

  return (app) => {
    registerRoute(app, layoutRoutes.layoutGet, ({ req, res }) => {
      const { etag, body } = store.response();
      res.setHeader('ETag', etag);
      // the registry says 200: the handler sends the 304 itself, and the adapter then leaves the response alone
      if (matchesEtag(req.headers['if-none-match'], etag)) res.status(304).end();
      return body;
    });
    registerRoute(app, layoutRoutes.layoutList, () => ({
      layouts: store.layouts().map((entry) => ({ ...entry, findings: entry.findings.slice(0, FINDINGS_MAX) })),
    }));
    registerRoute(app, layoutRoutes.layoutProposals, ({ query }) => ({
      proposals: store.proposals({ status: query.status, limit: query.limit ?? PROPOSALS_KEEP }).map(pendingSummaryOf),
    }));
    registerRoute(app, layoutRoutes.layoutProposalGet, ({ params }) => {
      const proposal = store.proposal(params.pid);
      if (proposal === null) throw new ApiError('proposal_not_found');
      return { proposal };
    });
    registerRoute(app, layoutRoutes.layoutProposalApply, ({ params, body }) =>
      mutation(() => store.applyProposal(params.pid, { candidateHash: body.candidateHash })),
    );
    registerRoute(app, layoutRoutes.layoutProposalReject, async ({ params, body }) => {
      requireEnabled();
      await answering(() => store.rejectProposal(params.pid, { restoreFile: body.restoreFile }));
      return { snapshot: snapshot() };
    });
    registerRoute(app, layoutRoutes.layoutOps, ({ body }) => mutation(() => store.applyOps(body)));
    registerRoute(app, layoutRoutes.layoutSwitch, ({ body }) => mutation(() => store.switchTo(body.id)));
    registerRoute(app, layoutRoutes.layoutUndo, ({ body }) =>
      mutation(() => store.undo({ to: body.to, baseHash: body.baseHash })),
    );
    registerRoute(app, layoutRoutes.layoutReset, ({ body }) => mutation(() => store.reset(body.id)));
    registerRoute(app, layoutRoutes.layoutSlots, () => {
      sweep();
      return { slots: slots() };
    });
    registerRoute(app, layoutRoutes.layoutSlotBind, async ({ params, body }) => {
      requireEnabled();
      sweep();
      if (!sessions.names().includes(body.session)) throw new ApiError('terminal_not_found');
      const { movedFrom } = await answering(() => store.slots.bind(params.slot, body.session));
      return { slots: slots(), movedFrom };
    });
    registerRoute(app, layoutRoutes.layoutSlotClear, ({ params }) => {
      requireEnabled();
      store.slots.clear(params.slot);
      sweep();
      return { slots: slots() };
    });
    registerRoute(app, layoutRoutes.layoutReportPost, async ({ body }) => {
      requireEnabled();
      const { rolledBack } = await answering(() => store.postReport(body));
      return { accepted: true as const, rolledBack };
    });
    registerRoute(app, layoutRoutes.layoutReportGet, ({ query }) => {
      const { clients } = store.reports();
      const { hash } = query;
      return {
        hash: store.snapshot().hash,
        clients: hash === undefined ? clients : clients.filter((client) => matchHash(client.layoutHash, hash)),
      };
    });
    registerRoute(app, layoutRoutes.layoutSettings, async ({ body }) => {
      await answering(() => store.updateSettings({ enabled: body.enabled }));
      return { snapshot: snapshot() };
    });
    sessions.onChange(sweep);
  };
}
