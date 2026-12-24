// How a prompt is typed into `claude`: a reviewed constant, not configuration. Its values are those of the recorded spike B
// (docs/design/spike-results.md); a new record of the spike changes this file in the same commit, and a test compares them.

export interface PromptProfile {
  /** The date of the recorded spike that passed; null means "not verified", and then nothing is typed. */
  readonly verifiedAt: string | null;
  /** The `claude` version that was measured. Another version can behave otherwise. */
  readonly claudeVersion: string | null;
  /** How text is delivered once the program asked for bracketed paste. */
  readonly pasteMode: 'bracketed' | 'typed';
  /** The pause between the text and the CR. */
  readonly submitDelayMs: number;
  /** How long a session has to look ready before it counts as ready. */
  readonly readySettleMs: number;
  /**
   * A fresh child has no turn yet, so the registry word `idle` alone makes it ready. Measured in a trusted folder only: what
   * the registry says while the folder trust question is open was NOT measured.
   */
  readonly readyFromRegistryOnly: boolean;
  /** A key sent before the CR when the program needs a paste boundary; `claude` needs none. */
  readonly extraBoundaryKey: string | null;
  /**
   * A prompt whose first visible character is one of these is refused. `!` runs the rest as a shell command without asking and
   * `/` runs a command of the client; `#` and `&` were plain text in the measured version and stay refused, because other
   * versions and a logged-in account give them a meaning.
   */
  readonly leadingModeChars: readonly string[];
}

export const VERIFIED_PROMPT_PROFILE: PromptProfile = Object.freeze({
  verifiedAt: '2026-12-24',
  claudeVersion: '2.1.358',
  pasteMode: 'bracketed',
  submitDelayMs: 300,
  readySettleMs: 1000,
  readyFromRegistryOnly: true,
  extraBoundaryKey: null,
  leadingModeChars: Object.freeze(['/', '!', '#', '&']),
});
