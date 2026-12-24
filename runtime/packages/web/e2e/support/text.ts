// The words a user reads in the browser specs of CAW-170: every one comes from the catalogue (`msg` of `src/test/msg.ts`,
// ADR 0072), so a spec never holds a typed English or Vietnamese literal and a reworded label does not touch it.
import { msg } from '../../src/test/msg.ts';

export const visibleText: typeof msg = msg;

/** A catalogue text as a regular expression that matches the whole accessible name of a control. */
export function wholeText(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

/** The exact number of a figure as its title spells it: the grouping of the English catalogue, the language of the specs. */
export function exactNumber(value: number): string {
  return value.toLocaleString('en-US');
}
