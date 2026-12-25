// The exit codes of the customization commands, as the guide prints them. 4 is the timeout of a wait (ADR 0108).
import { WAIT_EXIT_CODES } from '../cli/watch.ts';

export const CLI_EXIT_CODES: readonly { readonly code: number; readonly meaning: string }[] = [
  { code: 0, meaning: 'ok' },
  { code: 1, meaning: 'refused or findings: nothing was staged' },
  { code: 2, meaning: 'wrong usage' },
  { code: WAIT_EXIT_CODES.timeout, meaning: 'still pending at the timeout of a wait' },
];
