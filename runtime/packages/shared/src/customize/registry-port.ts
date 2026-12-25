// The one place where the customization code reads the panel registry (ADR 0124, 0128): the generated `BUILTIN_PANELS` and
// the functions over a definition.
import { z } from 'zod';

import { BUILTIN_PANELS } from '../layout/builtin-panels.generated.ts';
import type { PanelUnavailableReason } from '../layout/catalogue.ts';
import { EXAMPLE_DATA_PANELS } from '../layout/data/examples.ts';
import { JsonValueSchema, type JsonValue } from '../layout/json.ts';
import {
  catalogueFromDefinitions,
  panelTypeId,
  type PanelDefinition,
  type PanelEnvironment,
} from '../layout/panel-definition.ts';

export { PANEL_CATEGORIES, panelTypeId } from '../layout/panel-definition.ts';
export type { PanelDefinition, PanelEnvironment } from '../layout/panel-definition.ts';
export { FIELD_RANGES, SessionBindingSchema, type PanelField } from '../layout/fields.ts';
export type { PanelUnavailableReason } from '../layout/catalogue.ts';
export { LIFECYCLE_STATES } from '../api/entities.ts';
export { ProjectIdSchema } from '../api/ids.ts';
export { localize, type LocalText } from '../layout/local-text.ts';

/** A config of a data panel that works as it is (ADR 0131): the type has no default one. */
export function sampleDataConfig(): Record<string, JsonValue> {
  const config: unknown = EXAMPLE_DATA_PANELS[0]?.config;
  return z.record(z.string(), JsonValueSchema).parse(config);
}

export interface RegistryPanel {
  /** The type id, such as `caw.tokens.usage`. */
  readonly type: string;
  readonly definition: PanelDefinition;
  readonly available: boolean;
  /** `null` while the panel is available. */
  readonly reason: PanelUnavailableReason | null;
}

/** The panel types of the catalogue. Without `env` every type is available: the caller that knows the instance passes it. */
export function registryPanels(
  env?: PanelEnvironment,
  definitions: readonly PanelDefinition[] = BUILTIN_PANELS,
): RegistryPanel[] {
  const catalogue = catalogueFromDefinitions(definitions, env);
  return definitions.map((definition) => {
    const type = panelTypeId(definition);
    const facts = catalogue.get(type);
    return { type, definition, available: facts?.available ?? false, reason: facts?.reason ?? null };
  });
}
