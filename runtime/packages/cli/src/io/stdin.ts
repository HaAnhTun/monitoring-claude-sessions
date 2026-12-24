// A prompt that is not typed on the command line (ADR 0119): from stdin (`-`) or from a file. UTF-8 only and at most 16384
// bytes, checked while it is read, so that an endless pipe ends in a usage error. A byte order mark and the line breaks at the
// end (what `echo` and an editor add) are not part of the prompt. What the text may hold is decided by the app.
import { createReadStream } from 'node:fs';

import { CONTROL_LIMITS, McsError } from '@mcs/shared';

const MAX_BYTES = CONTROL_LIMITS.promptMaxBytes;
/** Room for a byte order mark and a final line break around a prompt of the largest size. */
const EXTRA_BYTES = 8;

function refused(message: string): McsError {
  return new McsError('USAGE', message, { hint: `a prompt is UTF-8 text of at most ${String(MAX_BYTES)} bytes` });
}

export async function readPromptStream(stream: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    size += bytes.length;
    if (size > MAX_BYTES + EXTRA_BYTES) throw refused('the prompt is too large');
    chunks.push(bytes);
  }
  let text: string;
  try {
    // the decoder drops a byte order mark
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw refused('the prompt is not UTF-8 text');
  }
  const trimmed = text.replace(/(?:\r?\n)+$/, '');
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_BYTES) throw refused('the prompt is too large');
  return trimmed;
}

export const readPromptStdin = (): Promise<string> => readPromptStream(process.stdin);

export async function readPromptFile(file: string): Promise<string> {
  try {
    return await readPromptStream(createReadStream(file));
  } catch (error) {
    if (error instanceof McsError) throw error;
    // the message of the system holds the path
    throw refused('the prompt file cannot be read');
  }
}
