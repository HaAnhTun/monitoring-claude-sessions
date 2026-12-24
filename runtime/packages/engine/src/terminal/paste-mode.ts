// Follows DEC private mode 2004 (bracketed paste) as the program in a terminal sets it, from the bytes it prints. The control
// plane reads it to decide how a typed prompt is delivered. It is an observation, never a safety barrier: whatever a program
// prints (a tool result too) can hold these bytes, and the prompt encoder refuses ESC in its text in every mode.
import type { PasteMode } from './types.ts';

/** A parameter list longer than this is abandoned, so the state stays small whatever a program prints. */
const PARAMETERS_MAX = 32;

const ESC = 0x1b;
const BRACKET = 0x5b; // [
const QUESTION = 0x3f; // ?
const BANG = 0x21; // !
const SEMICOLON = 0x3b;
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;
const LOWER_C = 0x63;
const LOWER_H = 0x68;
const LOWER_L = 0x6c;
const LOWER_P = 0x70;

export interface PasteModeTracker {
  /** Every chunk of output, in order; a sequence may be split between chunks at any byte. */
  feed(chunk: Uint8Array): void;
  /** `unknown` until the program has set or reset the mode. */
  value(): PasteMode;
}

/** Where the reader is: outside a sequence, after ESC, after `ESC [`, among the `?` parameters, or after `ESC [ !`. */
type State = 'ground' | 'escape' | 'csi' | 'private' | 'soft';

export function createPasteModeTracker(): PasteModeTracker {
  let state: State = 'ground';
  let mode: PasteMode = 'unknown';
  let parameters = '';

  const step = (byte: number): void => {
    if (byte === ESC) {
      state = 'escape';
      return;
    }
    switch (state) {
      case 'ground':
        return;
      case 'escape':
        // ESC c is the full reset.
        if (byte === LOWER_C) mode = 'off';
        state = byte === BRACKET ? 'csi' : 'ground';
        return;
      case 'csi':
        parameters = '';
        state = byte === QUESTION ? 'private' : byte === BANG ? 'soft' : 'ground';
        return;
      case 'soft':
        // CSI ! p is the soft reset.
        if (byte === LOWER_P) mode = 'off';
        state = 'ground';
        return;
      case 'private':
        if (((byte >= DIGIT_0 && byte <= DIGIT_9) || byte === SEMICOLON) && parameters.length < PARAMETERS_MAX) {
          parameters += String.fromCharCode(byte);
          return;
        }
        if ((byte === LOWER_H || byte === LOWER_L) && parameters.split(';').some((one) => Number(one) === 2004)) {
          mode = byte === LOWER_H ? 'on' : 'off';
        }
        state = 'ground';
        return;
    }
  };

  return {
    feed(chunk) {
      for (let at = 0; at < chunk.length; at += 1) {
        // Most output is plain text: jump to the next ESC instead of looking at every byte.
        if (state === 'ground') {
          const next = chunk.indexOf(ESC, at);
          if (next < 0) return;
          at = next;
        }
        step(chunk[at] ?? 0);
      }
    },
    value: () => mode,
  };
}
