// The facts of the two panel types of the default layout, until the panel registry supplies the full catalogue.
import type { PanelTypeFacts } from './catalogue.ts';
import { jsonPointer, makeFinding, type Finding } from './findings.ts';
import { SlotIdSchema } from './ids.ts';
import type { JsonValue } from './json.ts';
import { TERMINAL_MIN_WIDTH_PX } from './limits.ts';

type Config = Readonly<Record<string, JsonValue>>;

const BINDS = ['selected', 'slot'] as const;

function invalid(key: string, issue: string, allowed?: readonly string[]): Finding {
  return makeFinding('config_invalid', jsonPointer([key]), {
    hint: { issue, ...(allowed === undefined ? {} : { allowed: [...allowed] }) },
  });
}

const unknownKeys = (config: Config, known: readonly string[]): Finding[] =>
  Object.keys(config)
    .filter((key) => !known.includes(key))
    .map((key) => invalid(key, 'unknown_key', known));

/** `bind` is `selected` when absent; `slot` goes with `bind: slot` only. No session, folder or command can be named. */
function checkTerminal(config: Config): Finding[] {
  const bind = Object.hasOwn(config, 'bind') ? config['bind'] : 'selected';
  const slot = config['slot'];
  const findings = unknownKeys(config, ['bind', 'slot']);
  if (bind === 'slot') {
    if (!SlotIdSchema.safeParse(slot).success) findings.push(invalid('slot', 'slot_id'));
  } else if (bind !== 'selected') {
    findings.push(invalid('bind', 'not_allowed', BINDS));
  } else if (slot !== undefined) {
    findings.push(invalid('slot', 'slot_without_bind'));
  }
  return findings;
}

const projects: PanelTypeFacts = {
  id: 'caw.projects',
  available: true,
  single: true,
  sessionClass: false,
  sessionEntry: true,
  minWidthPx: null,
  permissions: [],
  bindingOf: () => null,
  checkConfig: (config) => unknownKeys(config, []),
  defaultConfig: () => ({}),
};

const terminal: PanelTypeFacts = {
  id: 'caw.terminal',
  available: true,
  single: false,
  sessionClass: true,
  sessionEntry: false,
  minWidthPx: TERMINAL_MIN_WIDTH_PX,
  permissions: [],
  bindingOf: (config) => {
    if (checkTerminal(config).length > 0) return null;
    const slot = config['slot'];
    return typeof slot === 'string' ? { kind: 'slot', slot } : { kind: 'selected' };
  },
  checkConfig: checkTerminal,
  defaultConfig: () => ({ bind: 'selected' }),
};

export const BOOTSTRAP_PANEL_FACTS: readonly PanelTypeFacts[] = [projects, terminal];
