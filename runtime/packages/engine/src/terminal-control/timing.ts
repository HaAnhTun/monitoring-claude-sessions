// The times of agent control that are not part of the prompt profile (the profile holds what a spike measured).

/** A person who typed less than this long ago is typing: nothing is typed for a program. */
export const HUMAN_ACTIVE_MS = 8000;
/** After the CR a turn has to be seen starting within this time (spike B waited 8 s), else the prompt counts as stalled. */
export const STALL_TIMEOUT_MS = 8000;
/** How often the start of the turn is looked for. */
export const STALL_POLL_MS = 100;

/** `lastHumanInputAt` and `now` are on the same clock; a stamp ahead of `now` (the clock went back) counts as typing. */
export function humanIsActive(lastHumanInputAt: number | null, now: number): boolean {
  return lastHumanInputAt !== null && now - lastHumanInputAt < HUMAN_ACTIVE_MS;
}
