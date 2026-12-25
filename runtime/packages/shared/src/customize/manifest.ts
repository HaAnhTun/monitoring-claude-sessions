// `customize --json` (ADR 0128): the facts an agent needs first. It never throws and reads nothing: the caller gathers the
// facts and every one of them may be unknown.
import type { CustomizeManifest } from '../cli/customize-results.ts';
import { CUSTOMIZE_CONTRACT } from './guide.ts';
import { DEFAULT_LAYOUT, LAYOUT_LIMITS, LAYOUT_SCHEMA_ID } from './layout-port.ts';
import { NOT_AVAILABLE, NOT_AVAILABLE_WHY_MAX } from './not-available.ts';
import { reasonText } from './reasons.ts';
import type { RegistryPanel } from './registry-port.ts';

export interface ManifestFacts {
  /** The command line name, for the hints. */
  readonly cli: string;
  readonly runtime: string;
  readonly instance: CustomizeManifest['instance'];
  /** The customization folder; `null` when it is not known. */
  readonly home: string | null;
  /** `null` when no layout could be read: the built-in default is named then. */
  readonly active: CustomizeManifest['active'] | null;
  readonly pending: CustomizeManifest['pending'];
  readonly layouts: CustomizeManifest['counts']['layouts'];
  /** The customization folder cannot be used. */
  readonly broken: boolean;
  readonly panels: readonly RegistryPanel[];
  /** How many data sources there are. */
  readonly sources: number;
}

const CAPABILITIES = ['layout.ops', 'layout.propose', 'layout.verify', 'panels.catalog'] as const;

/** At most three commands, none of which starts the app. */
export function nextSteps(facts: Pick<ManifestFacts, 'cli' | 'broken' | 'pending'>): string[] {
  const { cli, broken, pending } = facts;
  if (broken) return [`${cli} layout status`, `${cli} layout show --json`];
  if (pending.driftOnDisk || pending.proposals > 0) return [`${cli} layout proposals`, `${cli} layout show --json`];
  return [`${cli} layout show --json`, `${cli} customize catalog panels`, `${cli} customize schema ops`];
}

export function buildManifest(facts: ManifestFacts): CustomizeManifest {
  const unavailable = facts.panels.filter((panel) => !panel.available);
  return {
    contract: { customize: CUSTOMIZE_CONTRACT, layout: LAYOUT_SCHEMA_ID, runtime: facts.runtime },
    instance: facts.instance,
    home: facts.home,
    active: facts.active ?? { layout: DEFAULT_LAYOUT.id, builtin: true, hash: null, appliedAt: null },
    pending: facts.pending,
    health: facts.broken ? 'degraded' : 'ok',
    counts: {
      layouts: facts.layouts,
      panels: { available: facts.panels.length - unavailable.length, unavailable: unavailable.length },
      sources: facts.sources,
    },
    capabilities: [...CAPABILITIES],
    notAvailable: [
      ...unavailable.map((panel) => ({
        id: panel.type,
        why: reasonText(panel.reason).slice(0, NOT_AVAILABLE_WHY_MAX),
      })),
      ...NOT_AVAILABLE.map(({ id, why }) => ({ id, why })),
    ],
    limits: {
      panels: LAYOUT_LIMITS.MAX_PANELS,
      depth: LAYOUT_LIMITS.MAX_DEPTH,
      visibleTerminals: LAYOUT_LIMITS.MAX_VISIBLE_TERMINALS,
      layoutBytes: LAYOUT_LIMITS.LAYOUT_MAX_BYTES,
    },
    next: nextSteps(facts),
  };
}
