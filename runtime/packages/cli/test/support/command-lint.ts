// The executed guide (ADR 0128, 0130): every command that a text names for an agent is checked against the command table of
// this version, which is read from `help --json` in process. Used by the unit lint of the guide, the router and the home
// text, and by the tooling test of the recipes.
import path from 'node:path';

import { listSchemas } from '@mcs/shared/customize';
import { vi } from 'vitest';

import { main, type MainPaths } from '../../src/main.ts';
import type { CommandDescription } from '../../src/render/json.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const PATHS: MainPaths = {
  launcherPath: path.join(REPO, 'skills', 'monitoring-claude-sessions', 'scripts', 'mcs.mjs'),
  skillDir: path.join(REPO, 'skills', 'monitoring-claude-sessions'),
  runtimeDir: path.join(REPO, 'runtime'),
};

export type CommandTable = ReadonlyMap<string, CommandDescription>;

async function jsonOf(argv: readonly string[]): Promise<unknown> {
  const out: string[] = [];
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    out.push(String(chunk));
    return true;
  });
  try {
    const code = await main(argv, PATHS);
    if (code !== 0) throw new Error(`${argv.join(' ')} exited ${String(code)}`);
  } finally {
    write.mockRestore();
  }
  const envelope = JSON.parse(out.join('')) as { data: unknown };
  return envelope.data;
}

/** Every command of `help --json`, with its option table. */
export async function commandTable(): Promise<CommandTable> {
  const listed = (await jsonOf(['help', '--json'])) as { commands: { name: string }[] };
  const table = new Map<string, CommandDescription>();
  for (const { name } of listed.commands) {
    table.set(name, (await jsonOf(['help', ...name.split(' '), '--json'])) as CommandDescription);
  }
  return table;
}

/** A sentence, a list or a bracket ends a command in running text; nothing inside quotes does. */
const END = / {2}|`|;|\)|: |, |(?<!\.)\.(?: |$)/y;

/** The words of the command line that starts at `from`, up to the first end outside quotes. */
function wordsAt(line: string, from: number): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote = '';
  for (let i = from; i < line.length; i += 1) {
    const char = line[i] ?? '';
    if (quote !== '') {
      if (char === quote) quote = '';
      else word = (word ?? '') + char;
      continue;
    }
    // sticky, on the whole line: the end at a full stop looks at the character before it
    END.lastIndex = i;
    if (END.test(line)) break;
    if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (char === ' ') {
      if (word !== null) words.push(word);
      word = null;
    } else word = (word ?? '') + char;
  }
  if (word !== null) words.push(word);
  return words;
}

/** Every command of `text` that starts with `prefix` and a space, as its words. */
export function commandSpans(text: string, prefix: string): string[][] {
  return text.split('\n').flatMap((line) => {
    const spans: string[][] = [];
    for (let at = line.indexOf(`${prefix} `); at !== -1; at = line.indexOf(`${prefix} `, at + 1)) {
      spans.push(wordsAt(line, at + prefix.length + 1));
    }
    return spans;
  });
}

const CATALOG_SECTIONS = ['panels', 'sources', 'limits', 'examples'];
const NO_ARGUMENT = new Set(['customize', 'layout list', 'layout status', 'layout verify']);
/** `PID`, `[ID]`, `<HASH>`, `...` and a quoted `...` stand for what the reader fills in. */
const PLACEHOLDER = /^(?:\[?[A-Z]+\]?|<(?:HASH|PID)>|\.\.\.)$/;

function argumentProblem(command: string, index: number, word: string): string | null {
  if (NO_ARGUMENT.has(command)) return `'${command}' takes no argument, got '${word}'`;
  if (PLACEHOLDER.test(word)) return null;
  if (command === 'customize catalog' && index === 0 && !CATALOG_SECTIONS.includes(word)) {
    return `'${word}' is no section of the catalogue`;
  }
  if (command === 'customize schema' && !listSchemas().names.some((schema) => schema.name === word)) {
    return `'${word}' is no schema`;
  }
  return null;
}

/** What is wrong with one command: it does not exist, an option does not, or a value is not among the choices. */
export function commandProblems(table: CommandTable, words: readonly string[]): string[] {
  let length = Math.min(3, words.length);
  while (length > 0 && !table.has(words.slice(0, length).join(' '))) length -= 1;
  const command = words.slice(0, length).join(' ');
  const found = table.get(command);
  if (found === undefined) return [`no command '${words.join(' ')}'`];
  const problems: string[] = [];
  let argument = 0;
  for (let i = length; i < words.length; i += 1) {
    const word = words[i] ?? '';
    if (!word.startsWith('--')) {
      const problem = argumentProblem(command, argument, word);
      if (problem !== null) problems.push(problem);
      argument += 1;
      continue;
    }
    const option = found.options.find((one) => `--${one.name}` === word);
    if (option === undefined) {
      problems.push(`'${command}' has no option ${word}`);
      continue;
    }
    if (option.type !== 'string') continue;
    const value = words[i + 1];
    if (value === undefined || value.startsWith('--')) {
      problems.push(`${word} of '${command}' needs a value`);
      continue;
    }
    i += 1;
    if (option.choices !== null && !PLACEHOLDER.test(value) && !option.choices.includes(value)) {
      problems.push(`'${value}' is no choice of ${word} of '${command}'`);
    }
  }
  return problems;
}

/** A verb that would change what is applied: the command line has none (ADR 0129), so no text for an agent names one. */
export const FORBIDDEN_VERBS = /\blayout (?:apply|edit|undo|reset|switch|amend|rebase)\b|--(?:amend|rebase)\b/;
