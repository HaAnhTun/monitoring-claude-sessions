// Identifiers of the layout system (ADR 0120).
import { z } from 'zod';

import { RESERVED_SLUGS } from '../ids.ts';

const PANEL_INSTANCE_ID_MAX = 32;

/** A layout id is a file name (`layouts/<id>.json`), so the Windows device names are refused. */
export const LayoutIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,39}$/)
  .refine((id) => !RESERVED_SLUGS.has(id), { message: 'reserved' })
  .meta({ id: 'LayoutId' });

export const PanelInstanceIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .meta({ id: 'PanelInstanceId' });

/** `<namespace>.<name>` or `<namespace>.<group>.<name>`, such as `caw.terminal` and `caw.tokens.usage`. */
export const PanelTypeIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,31}\.[a-z][a-z0-9-]{0,31}(\.[a-z][a-z0-9-]{0,31})?$/)
  .meta({ id: 'PanelTypeId' });

export const SlotIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,15}$/)
  .meta({ id: 'SlotId' });
export const ProposalIdSchema = z
  .string()
  .regex(/^p-[0-9a-z]{8}$/)
  .meta({ id: 'ProposalId' });
export const ClientIdSchema = z
  .string()
  .regex(/^c-[0-9a-z]{4,16}$/)
  .meta({ id: 'ClientId' });

/** The hash of a layout: `sha256:` over its canonical form (`layoutHashInput`), computed by the engine. */
export const LayoutHashSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .meta({ id: 'LayoutHash' });
/** What a client may send to name a hash: at least 12 of the digits. */
export const HashPrefixSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{12,64}$/)
  .meta({ id: 'HashPrefix' });

export function matchHash(full: string, given: string): boolean {
  return HashPrefixSchema.safeParse(given).success && full.startsWith(given);
}

/** A free instance id named after the type: `caw.git` gives `git`, then `git-2`. */
export function suggestInstanceId(use: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const name = PanelTypeIdSchema.safeParse(use).success ? (use.split('.')[1] ?? 'panel') : 'panel';
  let id = name;
  for (let n = 2; used.has(id); n += 1) {
    const suffix = `-${String(n)}`;
    id = `${name.slice(0, PANEL_INSTANCE_ID_MAX - suffix.length)}${suffix}`;
  }
  return id;
}
