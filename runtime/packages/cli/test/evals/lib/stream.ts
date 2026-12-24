// Reads what `claude -p --output-format stream-json --verbose` prints: one JSON event per line. Only what the evals score is
// taken (final answer, cost, tool uses, the size of every tool result); unknown events pass by, and a line that is no JSON is
// counted, never thrown.

export interface ToolUse {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

export interface ToolResult {
  readonly toolUseId: string;
  /** UTF-8 bytes of the text of the result: what the model had to read. */
  readonly bytes: number;
  readonly isError: boolean;
  readonly text: string;
}

export interface StreamSummary {
  /** The answer of the `result` event, or null when the run did not end with one. */
  readonly finalText: string | null;
  readonly subtype: string | null;
  /** True for an error result and for a run without a result event. */
  readonly isError: boolean;
  readonly costUsd: number | null;
  readonly model: string | null;
  readonly toolUses: readonly ToolUse[];
  readonly toolResults: readonly ToolResult[];
  readonly skippedLines: number;
}

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const stringOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function contentBlocks(event: Json): Json[] {
  const message = event['message'];
  const content = isObject(message) ? message['content'] : undefined;
  return Array.isArray(content) ? content.filter(isObject) : [];
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(isObject)
    .map((block) => stringOf(block['text']) ?? '')
    .join('');
}

export function parseStream(stdout: string): StreamSummary {
  let finalText: string | null = null;
  let subtype: string | null = null;
  let isError = true;
  let costUsd: number | null = null;
  let model: string | null = null;
  const toolUses: ToolUse[] = [];
  const toolResults: ToolResult[] = [];
  let skippedLines = 0;
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      skippedLines += 1;
      continue;
    }
    if (!isObject(event)) continue;
    if (event['type'] === 'system') model ??= stringOf(event['model']);
    if (event['type'] === 'assistant') {
      for (const block of contentBlocks(event)) {
        if (block['type'] !== 'tool_use') continue;
        toolUses.push({
          id: stringOf(block['id']) ?? '',
          name: stringOf(block['name']) ?? '',
          input: block['input'],
        });
      }
    }
    if (event['type'] === 'user') {
      for (const block of contentBlocks(event)) {
        if (block['type'] !== 'tool_result') continue;
        const text = textOf(block['content']);
        toolResults.push({
          toolUseId: stringOf(block['tool_use_id']) ?? '',
          bytes: Buffer.byteLength(text),
          isError: block['is_error'] === true,
          text,
        });
      }
    }
    if (event['type'] === 'result') {
      finalText = stringOf(event['result']);
      subtype = stringOf(event['subtype']);
      isError = event['is_error'] === true;
      costUsd = typeof event['total_cost_usd'] === 'number' ? event['total_cost_usd'] : null;
    }
  }
  return { finalText, subtype, isError, costUsd, model, toolUses, toolResults, skippedLines };
}
