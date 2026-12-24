// The numbers a scenario may expect (06 6.2), computed from the builder inputs and never from the files: every message id is
// counted once per scenario with the per-field maximum of its values, and the first builder that holds it owns it, in plan
// order (session files are written in that order, so the original of a copy is the oldest file, 02 6.2 rules 6 and 7).
import type { TranscriptBuilder, UsageNumbers } from '../transcript.ts';
import type { ScenarioExpectation, SessionExpectation, UsageTotals } from './types.ts';

export interface BuiltSession {
  readonly key: string;
  readonly main: TranscriptBuilder;
  readonly agents: readonly TranscriptBuilder[];
  /** What the builders cannot say: the lifecycle state, the calls left open and the classification. */
  readonly facts: Pick<SessionExpectation, 'lifecycle' | 'pendingTools' | 'invalidLines' | 'label' | 'matched'>;
}

interface Message {
  readonly values: UsageNumbers;
  readonly session: string;
  readonly isAgent: boolean;
}

function maximum(a: UsageNumbers, b: Readonly<UsageNumbers>): UsageNumbers {
  return {
    input_tokens: Math.max(a.input_tokens, b.input_tokens),
    output_tokens: Math.max(a.output_tokens, b.output_tokens),
    cache_read_input_tokens: Math.max(a.cache_read_input_tokens, b.cache_read_input_tokens),
    cache_creation_input_tokens: Math.max(a.cache_creation_input_tokens, b.cache_creation_input_tokens),
  };
}

function messagesOf(sessions: readonly BuiltSession[]): Map<string, Message> {
  const messages = new Map<string, Message>();
  for (const session of sessions) {
    for (const builder of [session.main, ...session.agents]) {
      for (const [id, usage] of builder.usageByMessage()) {
        const known = messages.get(id);
        messages.set(
          id,
          known === undefined
            ? { values: { ...usage }, session: session.key, isAgent: builder !== session.main }
            : { ...known, values: maximum(known.values, usage) },
        );
      }
    }
  }
  return messages;
}

function totals(messages: Iterable<Message>): UsageTotals {
  const out = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 0 };
  for (const { values } of messages) {
    out.input += values.input_tokens;
    out.output += values.output_tokens;
    out.cacheRead += values.cache_read_input_tokens;
    out.cacheCreation += values.cache_creation_input_tokens;
    out.turns += 1;
  }
  return out;
}

export function expectationsOf(sessions: readonly BuiltSession[]): ScenarioExpectation {
  const messages = messagesOf(sessions);
  const all = [...messages.values()];
  return {
    sessions: Object.fromEntries(
      sessions.map((session) => {
        const owned = all.filter((message) => message.session === session.key);
        const builders = [session.main, ...session.agents];
        const expectation: SessionExpectation = {
          usageOwn: totals(owned.filter((message) => !message.isAgent)),
          usageTotal: totals(owned),
          toolCalls: builders.reduce((sum, b) => sum + b.toolUseCount(), 0),
          toolErrors: builders.reduce((sum, b) => sum + b.toolErrorCount(), 0),
          ...session.facts,
        };
        return [session.key, expectation];
      }),
    ),
    instanceUsage: totals(all),
  };
}
