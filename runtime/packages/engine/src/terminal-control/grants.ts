// The grants of agent control (ADR 0116): what a person allowed one script to do. Memory only, so every grant ends with the
// instance. The bearer is returned once and kept as a SHA-256 only. A grant holds verbs, folders, named sessions, the sessions
// it started, budgets and an absolute expiry; nothing moves the expiry, the verbs, the folders or the budgets after the person
// created it. A session outside the scope is answered exactly like one that does not exist. Nothing here logs or writes.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import {
  CONTROL_LIMITS,
  GRANT_LABEL_RE,
  toIsoTime,
  type Clock,
  type ControlVerb,
  type ControlledSession,
  type GrantBudgets,
  type GrantKind,
  type GrantView,
} from '@mcs/shared';

import {
  budgetError,
  checkPrompt,
  checkSpawn,
  checkWait,
  newRequestBucket,
  recentStamps,
  takeRequest,
  type RequestBucket,
} from './budgets.ts';
import { ControlError } from './errors.ts';

const FAILURE_WINDOW_MS = 60_000;
/** Wrong bearers inside the window after which wrong ones are `rate_limited`. A right one still works. */
const MAX_FAILURES = 8;
const KEY_MEMORY_MS = 600_000;
const MAX_KEYS = 64;
const SECRET_BYTES = 32;
const ID_BYTES = 6;
/** A longer header is not a bearer of a grant. */
const HEADER_MAX_CHARS = 64;
const BEARER_RE = /^bearer (cawg_[A-Za-z0-9_-]{43})$/i;

export type GrantRevokeReason = 'expired' | 'revoked' | 'paused' | 'mode_off' | 'shutdown' | 'audit_failed';

export interface CreateGrantInput {
  readonly label: string;
  readonly verbs: readonly ControlVerb[];
  /** The folders a session may be started in: the caller resolved the keys of the folder list to paths. */
  readonly folders: readonly { readonly key: string; readonly path: string }[];
  /** Sessions that the person chose, besides those the grant starts. */
  readonly named: readonly string[];
  readonly ttlSeconds: number;
  readonly budgets: GrantBudgets;
  readonly allowUnpromptedChildren: boolean;
}

export interface GrantPrincipal {
  readonly grantId: string;
  readonly kind: GrantKind;
  readonly label: string;
  /** A script grant belongs to no session. */
  readonly subject: null;
}

export type GrantVerdict =
  | { readonly ok: true; readonly principal: GrantPrincipal }
  | { readonly ok: false; readonly reason: 'invalid' | 'budget' }
  | { readonly ok: false; readonly reason: 'rate_limited'; readonly retryAfterMs: number };

export type SessionRole = 'child' | 'named' | 'taken_over' | 'none';

export interface Reservation {
  /** Frees what was taken; a second call does nothing. */
  release(): void;
}

export interface SpawnReservation extends Reservation {
  /** Records the started session. False when the grant ended meanwhile: the session is then nobody's. */
  commit(name: string): boolean;
}

export interface PromptReservation extends Reservation {
  /** Something was typed: the prompt stays counted. */
  commit(): void;
}

export interface GrantStore {
  /** Throws `control_disabled` while control is not on, `control_budget` (`grants`) at the cap of live grants. */
  create(input: CreateGrantInput): { grant: GrantView; bearer: string };
  /** Judges an `Authorization` header. A valid bearer takes one request from the bucket of its grant. */
  verify(header: string | undefined): GrantVerdict;
  /** Throws `grant_not_found`. */
  view(id: string): GrantView;
  list(): GrantView[];
  /** Throws `grant_not_found`. */
  revoke(id: string): void;
  revokeAll(reason: GrantRevokeReason): void;
  /** Ends the grants past their expiry. Every other method does it first; a timer calls it between requests. */
  sweep(): void;
  /** Now while a grant lives, else when the last one ended; null when there never was one. */
  lastLiveAt(): number | null;

  roleOf(id: string, name: string): SessionRole;
  /** The one check before an operation: the grant, the verb, then the session. Throws the refusal. */
  authorize(id: string, verb: ControlVerb, name?: string): void;
  /** A person takes a session back from every grant that holds it; answers how many did. */
  takeOver(name: string): number;
  /** Sessions taken back from a live grant that no live grant can use. */
  takenOver(): string[];
  /** The live sessions that grants control, without those a person took back. */
  controlled(): ControlledSession[];
  /** The terminal of a session ended. */
  sessionEnded(name: string): void;

  reserveSpawn(id: string, room: { liveTerminals: number; maxSessions: number }): SpawnReservation;
  reservePrompt(id: string, name: string, bytes: number): PromptReservation;
  reserveWait(id: string): Reservation;
  /** The answer of a prompt sent before with the same key to the same session, for 10 minutes. */
  recallPrompt(id: string, name: string, key: string): unknown;
  rememberPrompt(id: string, name: string, key: string, answer: unknown): void;

  onRevoked(listener: (grant: { id: string; label: string }, reason: GrantRevokeReason) => void): () => void;
  onTakenOver(listener: (name: string) => void): () => void;
  /** One call per wrong bearer, for the audit. */
  onAuthFailure(listener: () => void): () => void;
}

interface Grant {
  readonly id: string;
  readonly label: string;
  readonly verbs: ReadonlySet<ControlVerb>;
  readonly folders: readonly { readonly key: string; readonly path: string }[];
  readonly named: Set<string>;
  readonly children: Set<string>;
  readonly excluded: Set<string>;
  readonly allowUnpromptedChildren: boolean;
  readonly budgets: GrantBudgets;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly hash: Buffer;
  lastUsedAt: number | null;
  uses: number;
  childrenUsed: number;
  starting: number;
  prompts: number;
  promptTimes: number[];
  readonly lastPromptAt: Map<string, number>;
  waits: number;
  bucket: RequestBucket;
  readonly keys: Map<string, { at: number; answer: unknown }>;
}

const sha256 = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();

const within = (value: number, min: number, max: number): number => Math.min(Math.max(Math.trunc(value), min), max);

function listen<T>(set: Set<T>, listener: T): () => void {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function createGrantStore(o: {
  readonly clock: Clock;
  /** Control is on: nothing creates a grant otherwise. */
  readonly isOn: () => boolean;
}): GrantStore {
  const { clock, isOn } = o;
  const grants = new Map<string, Grant>();
  const revokedListeners = new Set<(grant: { id: string; label: string }, reason: GrantRevokeReason) => void>();
  const takenListeners = new Set<(name: string) => void>();
  const failureListeners = new Set<() => void>();
  /** Terminal names are never used twice in a service life, so both sets only grow with the sessions of the instance. */
  const endedSessions = new Set<string>();
  const reclaimed = new Set<string>();
  let failures: number[] = [];
  let lastEndedAt: number | null = null;
  let starting = 0;
  let waiting = 0;

  const end = (grant: Grant, reason: GrantRevokeReason, at: number): void => {
    if (!grants.delete(grant.id)) return;
    lastEndedAt = Math.max(lastEndedAt ?? at, at);
    for (const listener of revokedListeners) listener({ id: grant.id, label: grant.label }, reason);
  };

  const sweep = (): void => {
    const now = clock.now();
    for (const grant of [...grants.values()]) {
      if (now >= grant.expiresAt) end(grant, 'expired', grant.expiresAt);
    }
  };

  const find = (id: string): Grant | undefined => {
    sweep();
    return grants.get(id);
  };

  /** The grant of an operation that is under way. */
  const alive = (id: string): Grant => {
    const grant = find(id);
    if (grant === undefined) throw new ControlError('grant_required');
    return grant;
  };

  const roleIn = (grant: Grant, name: string): SessionRole => {
    if (grant.excluded.has(name)) return 'taken_over';
    if (grant.children.has(name)) return 'child';
    return grant.named.has(name) ? 'named' : 'none';
  };

  const liveChildren = (grant: Grant): number =>
    grant.starting + [...grant.children].filter((name) => !endedSessions.has(name)).length;

  const viewOf = (grant: Grant): GrantView => ({
    id: grant.id,
    label: grant.label,
    kind: 'script',
    subject: null,
    verbs: [...grant.verbs],
    folders: grant.folders.map((folder) => ({ ...folder })),
    named: [...grant.named],
    allowUnpromptedChildren: grant.allowUnpromptedChildren,
    budgets: { ...grant.budgets },
    used: { children: grant.childrenUsed, live: liveChildren(grant), prompts: grant.prompts, uses: grant.uses },
    createdAt: toIsoTime(grant.createdAt),
    expiresAt: toIsoTime(grant.expiresAt),
    idleExpiresAt: null,
    lastUsedAt: grant.lastUsedAt === null ? null : toIsoTime(grant.lastUsedAt),
  });

  const existing = (id: string): Grant => {
    const grant = find(id);
    if (grant === undefined) throw new ControlError('grant_not_found');
    return grant;
  };

  const refuseBearer = (): GrantVerdict => {
    const now = clock.now();
    failures = recentStamps(failures, now);
    for (const listener of failureListeners) listener();
    const [oldest] = failures;
    if (oldest !== undefined && failures.length >= MAX_FAILURES) {
      return { ok: false, reason: 'rate_limited', retryAfterMs: oldest + FAILURE_WINDOW_MS - now };
    }
    failures.push(now);
    return { ok: false, reason: 'invalid' };
  };

  return {
    create(input) {
      if (!isOn()) throw new ControlError('control_disabled');
      sweep();
      if (grants.size >= CONTROL_LIMITS.maxGrants) throw budgetError('grants');
      if (!GRANT_LABEL_RE.test(input.label) || input.verbs.length === 0) {
        throw new RangeError('createGrantStore: a grant needs a label of the allowed shape and a verb');
      }
      const now = clock.now();
      const ttl = CONTROL_LIMITS.scriptTtlSeconds;
      const bearer = `cawg_${randomBytes(SECRET_BYTES).toString('base64url')}`;
      const grant: Grant = {
        id: `g_${randomBytes(ID_BYTES).toString('hex')}`,
        label: input.label,
        verbs: new Set(input.verbs),
        folders: input.folders.map(({ key, path }) => ({ key, path })),
        named: new Set(input.named),
        children: new Set(),
        excluded: new Set(),
        allowUnpromptedChildren: input.allowUnpromptedChildren,
        budgets: {
          maxChildren: within(input.budgets.maxChildren, 0, CONTROL_LIMITS.maxChildren.cap),
          maxLive: within(input.budgets.maxLive, 0, CONTROL_LIMITS.maxLive.cap),
          maxPrompts: within(input.budgets.maxPrompts, 0, CONTROL_LIMITS.maxPrompts.cap),
          promptsPerMinute: within(input.budgets.promptsPerMinute, 1, CONTROL_LIMITS.promptsPerMinute.cap),
        },
        createdAt: now,
        expiresAt: now + within(input.ttlSeconds, ttl.min, ttl.max) * 1000,
        hash: sha256(bearer),
        lastUsedAt: null,
        uses: 0,
        childrenUsed: 0,
        starting: 0,
        prompts: 0,
        promptTimes: [],
        lastPromptAt: new Map(),
        waits: 0,
        bucket: newRequestBucket(now),
        keys: new Map(),
      };
      grants.set(grant.id, grant);
      return { grant: viewOf(grant), bearer };
    },

    verify(header) {
      sweep();
      if (header === undefined) return { ok: false, reason: 'invalid' };
      const match = header.length <= HEADER_MAX_CHARS ? BEARER_RE.exec(header) : null;
      const digest = sha256(match?.[1] ?? '');
      let found: Grant | undefined;
      // Every grant is compared, with no early exit.
      for (const grant of grants.values()) if (timingSafeEqual(digest, grant.hash)) found = grant;
      if (found === undefined) return refuseBearer();
      const now = clock.now();
      const taken = takeRequest(found.bucket, now);
      found.bucket = taken.bucket;
      if (!taken.ok) return { ok: false, reason: 'budget' };
      found.uses += 1;
      found.lastUsedAt = now;
      return { ok: true, principal: { grantId: found.id, kind: 'script', label: found.label, subject: null } };
    },

    view: (id) => viewOf(existing(id)),
    list() {
      sweep();
      return [...grants.values()].map(viewOf);
    },
    revoke(id) {
      end(existing(id), 'revoked', clock.now());
    },
    revokeAll(reason) {
      sweep();
      for (const grant of [...grants.values()]) end(grant, reason, clock.now());
    },
    sweep,
    lastLiveAt() {
      sweep();
      return grants.size > 0 ? clock.now() : lastEndedAt;
    },

    roleOf(id, name) {
      const grant = find(id);
      return grant === undefined ? 'none' : roleIn(grant, name);
    },
    authorize(id, verb, name) {
      const grant = alive(id);
      if (!grant.verbs.has(verb)) throw new ControlError('grant_scope');
      if (name === undefined) return;
      const role = roleIn(grant, name);
      if (role === 'none') throw new ControlError('terminal_not_found');
      if (role === 'taken_over') throw new ControlError('taken_over');
      // A session that the grant did not start is never killed by it.
      if (role === 'named' && verb === 'kill') throw new ControlError('grant_scope');
    },
    takeOver(name) {
      sweep();
      // Remembered also when no grant holds it yet: a session can be taken back while its start is being recorded.
      reclaimed.add(name);
      let count = 0;
      for (const grant of grants.values()) {
        const role = roleIn(grant, name);
        if (role === 'child' || role === 'named') {
          grant.excluded.add(name);
          count += 1;
        }
      }
      if (count > 0) for (const listener of takenListeners) listener(name);
      return count;
    },
    takenOver() {
      sweep();
      const live = [...grants.values()];
      // A person may name a session again in a new grant: it is then usable, though the old grant stays excluded.
      const held = (name: string): boolean =>
        live.some((grant) => {
          const role = roleIn(grant, name);
          return role === 'child' || role === 'named';
        });
      return [...new Set(live.flatMap((grant) => [...grant.excluded]))].filter((name) => !held(name));
    },
    controlled() {
      sweep();
      return [...grants.values()].flatMap((grant) => {
        const row = (name: string, role: 'child' | 'named'): ControlledSession => {
          const at = grant.lastPromptAt.get(name);
          return { name, grantId: grant.id, role, lastPromptAt: at === undefined ? null : toIsoTime(at) };
        };
        const kept = (name: string): boolean => !grant.excluded.has(name) && !endedSessions.has(name);
        return [
          ...[...grant.children].filter(kept).map((name) => row(name, 'child')),
          ...[...grant.named].filter(kept).map((name) => row(name, 'named')),
        ];
      });
    },
    sessionEnded(name) {
      // A started session stays in the scope, so that a wait on it can be answered; a named one leaves it.
      endedSessions.add(name);
      for (const grant of grants.values()) grant.named.delete(name);
    },

    reserveSpawn(id, room) {
      const grant = alive(id);
      const full = checkSpawn({
        budgets: grant.budgets,
        childrenUsed: grant.childrenUsed,
        liveChildren: liveChildren(grant),
        liveTerminals: room.liveTerminals + starting,
        maxSessions: room.maxSessions,
      });
      if (full !== null) throw budgetError(full);
      grant.childrenUsed += 1;
      grant.starting += 1;
      starting += 1;
      let open = true;
      const settle = (): boolean => {
        if (!open) return false;
        open = false;
        grant.starting -= 1;
        starting -= 1;
        return true;
      };
      return {
        commit(name) {
          if (!settle() || grants.get(grant.id) !== grant) return false;
          grant.children.add(name);
          if (reclaimed.has(name)) grant.excluded.add(name);
          return true;
        },
        release() {
          if (settle()) grant.childrenUsed -= 1;
        },
      };
    },
    reservePrompt(id, name, bytes) {
      const grant = alive(id);
      const now = clock.now();
      const full = checkPrompt({
        budgets: grant.budgets,
        promptsUsed: grant.prompts,
        promptTimes: grant.promptTimes,
        bytes,
        now,
      });
      if (full !== null) throw budgetError(full);
      grant.prompts += 1;
      grant.promptTimes = [...recentStamps(grant.promptTimes, now), now];
      let open = true;
      return {
        commit() {
          if (!open) return;
          open = false;
          grant.lastPromptAt.set(name, clock.now());
        },
        release() {
          if (!open) return;
          open = false;
          grant.prompts -= 1;
          const index = grant.promptTimes.indexOf(now);
          if (index >= 0) grant.promptTimes.splice(index, 1);
        },
      };
    },
    reserveWait(id) {
      const grant = alive(id);
      const full = checkWait({ grantWaits: grant.waits, instanceWaits: waiting });
      if (full !== null) throw budgetError(full);
      grant.waits += 1;
      waiting += 1;
      let open = true;
      return {
        release() {
          if (!open) return;
          open = false;
          grant.waits -= 1;
          waiting -= 1;
        },
      };
    },
    recallPrompt(id, name, key) {
      const kept = find(id)?.keys.get(`${name}\n${key}`);
      return kept !== undefined && clock.now() - kept.at < KEY_MEMORY_MS ? kept.answer : undefined;
    },
    rememberPrompt(id, name, key, answer) {
      const keys = find(id)?.keys;
      if (keys === undefined) return;
      keys.delete(`${name}\n${key}`);
      keys.set(`${name}\n${key}`, { at: clock.now(), answer });
      for (const oldest of keys.keys()) {
        if (keys.size <= MAX_KEYS) break;
        keys.delete(oldest);
      }
    },

    onRevoked: (listener) => listen(revokedListeners, listener),
    onTakenOver: (listener) => listen(takenListeners, listener),
    onAuthFailure: (listener) => listen(failureListeners, listener),
  };
}
