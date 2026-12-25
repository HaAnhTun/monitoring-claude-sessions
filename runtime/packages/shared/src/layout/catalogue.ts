// The port through which the validator, the operations, the store and the CLI learn about panel types (ADR 0120). It is
// deliberately small: the field vocabulary and the panel definitions belong to the panel registry.
import { z } from 'zod';

import type { Finding } from './findings.ts';
import type { JsonValue } from './json.ts';

export const PanelUnavailableReasonSchema = z.enum(['kind_task', 'disabled', 'source_off', 'requires']);
export type PanelUnavailableReason = z.infer<typeof PanelUnavailableReasonSchema>;

export type PanelBinding = { kind: 'selected' } | { kind: 'slot'; slot: string };

export interface PanelTypeFacts {
  /** A panel type id, such as `caw.terminal`. */
  readonly id: string;
  readonly available: boolean;
  readonly reason?: PanelUnavailableReason;
  /** One instance per layout. */
  readonly single: boolean;
  /** Counts toward the visible terminals. */
  readonly sessionClass: boolean;
  /** Can start or resume a session (the `no_session_entry` rule). */
  readonly sessionEntry: boolean;
  readonly minWidthPx: number | null;
  readonly permissions: readonly string[];
  /** The session a terminal shows; `null` for every other type and for a config that says none. */
  bindingOf(config: Readonly<Record<string, JsonValue>>): PanelBinding | null;
  /**
   * Findings with paths relative to the config object; the validator puts the panel's path in front. A fix may be a
   * proposal only (a data panel): `validateLayout` shows none that it has not proved.
   */
  checkConfig?(config: Readonly<Record<string, JsonValue>>): readonly Finding[];
  defaultConfig(): Readonly<Record<string, JsonValue>>;
}

export interface PanelCatalogue {
  get(use: string): PanelTypeFacts | undefined;
  ids(): readonly string[];
}

export function createStaticCatalogue(facts: readonly PanelTypeFacts[]): PanelCatalogue {
  const byId = new Map(facts.map((entry) => [entry.id, entry]));
  return {
    get: (use) => byId.get(use),
    ids: () => [...byId.keys()],
  };
}
