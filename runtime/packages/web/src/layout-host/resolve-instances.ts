// What each instance of a layout document becomes on this monitor. Pure: it reads the document and changes nothing, so the
// config of a panel that cannot be shown stays where it is.
import {
  catalogueFromDefinitions,
  localize,
  validatePanelConfig,
  type Finding,
  type LayoutDocument,
  type LayoutGetResponse,
  type PanelCatalogue,
  type PanelConfig,
  type PanelEnvironment,
  type PanelInstance,
  type PanelUnavailableReason,
} from '@mcs/shared/layout';

import type { PanelRegistration, PanelRegistry } from '../panels-registry/types.ts';

/** What the placeholder card says: the reason of the catalogue, or the requirement that is not met. */
export type PlaceholderDetail = 'unknown_type' | PanelUnavailableReason | 'terminal' | 'hooks';

export type InstanceState =
  | {
      readonly kind: 'ready';
      readonly id: string;
      readonly registration: PanelRegistration;
      /** Validated, the defaults filled. */
      readonly config: Readonly<PanelConfig>;
      readonly title: string;
    }
  | {
      readonly kind: 'placeholder';
      readonly id: string;
      readonly use: string;
      readonly reason: 'unknown_type' | 'unavailable';
      readonly detail: PlaceholderDetail;
      /** As the document has it. */
      readonly config: Readonly<PanelConfig>;
      readonly title: string;
    }
  | {
      readonly kind: 'invalid-config';
      readonly id: string;
      readonly use: string;
      /** Errors only, with paths relative to the config. */
      readonly findings: readonly Finding[];
      /** As the document has it. */
      readonly config: Readonly<PanelConfig>;
      readonly title: string;
    };

export interface ResolveEnvironment extends PanelEnvironment {
  readonly locale: string;
  /** The facts about the types; without it they come from the definitions of the registry. */
  readonly catalogue?: PanelCatalogue;
}

/** What `GET /layout` says about each instance. */
export type ServerAvailability = LayoutGetResponse['panels'];

function detailOf(
  reason: PanelUnavailableReason,
  registration: PanelRegistration,
  env: ResolveEnvironment,
): PlaceholderDetail {
  if (reason !== 'requires') return reason;
  const met = { terminal: env.terminalAvailable, hooks: env.hooks };
  return registration.definition.availability.requires.find((requirement) => !met[requirement]) ?? reason;
}

function resolveOne(
  id: string,
  instance: PanelInstance,
  registration: PanelRegistration | undefined,
  env: ResolveEnvironment,
  answer: ServerAvailability[string] | undefined,
): InstanceState {
  const { use, config } = instance;
  const name = instance.title ?? registration?.definition.name;
  const title = name === undefined ? id : localize(name, env.locale);
  if (registration === undefined) {
    return { kind: 'placeholder', id, use, reason: 'unknown_type', detail: 'unknown_type', config, title };
  }
  const { definition } = registration;
  const facts = env.catalogue?.get(use) ?? catalogueFromDefinitions([definition], env).get(use);
  // the server answers for itself and for the command line, so the two never disagree with the page
  const verdict = answer ?? facts;
  if (verdict?.available === false) {
    const detail = detailOf(verdict.reason ?? 'requires', registration, env);
    return { kind: 'placeholder', id, use, reason: 'unavailable', detail, config, title };
  }
  const checked = validatePanelConfig(definition, config);
  const findings = (facts?.checkConfig?.(config) ?? checked.findings).filter((found) => found.severity === 'error');
  if (findings.length > 0) return { kind: 'invalid-config', id, use, findings, config, title };
  return { kind: 'ready', id, registration, config: checked.config, title };
}

/** The state of every instance of the document, in its order. */
export function resolveInstances(
  doc: LayoutDocument,
  registry: PanelRegistry,
  env: ResolveEnvironment,
  server?: ServerAvailability,
): ReadonlyMap<string, InstanceState> {
  return new Map(
    Object.entries(doc.panels).map(([id, instance]) => [
      id,
      resolveOne(id, instance, registry.get(instance.use), env, server?.[id]),
    ]),
  );
}
