// Every command line a document shows must name a real command and real options (ADR 0075 decision 4). The catalogue is
// `help --json` of the CLI, so nothing about the commands is written twice.
// Read: the lines of fenced blocks tagged sh, bash, powershell or console that start with a program word (`$CAW`, `$MCS`,
// `mcs`, `caw`, `node .../caw.mjs`), such lines outside a block when they start with `$CAW`, `$MCS` or `node`, and inline
// code that starts with a program word. An inline `mcs` or `caw` span is a mention: its command and options are checked, not what it leaves
// out. Blocks of another tag (`text`) are not read.
// Documents: docs/ (without docs/decisions and docs/design, which record the past), README*.md and skills/ (without bundles).
// Usage:  node scripts/doc-commands.mjs [--root <skill folder>] [--cli <entry>]     (the second half of `npm run docs:check`)
// Exit codes: 0 every line is valid, 1 a line is not (or the CLI cannot be run), 2 usage.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEFAULT_CLI, loadCatalogue } from './gen-docs.mjs';
import { RUNTIME_ROOT } from './lib.mjs';

const COMMAND_TAGS = new Set(['sh', 'bash', 'powershell', 'console']);
const LAUNCHER = String.raw`node\s+(?:"[^"]*(?:mcs|caw)\.mjs"|'[^']*(?:mcs|caw)\.mjs'|[^\s"']*(?:mcs|caw)\.mjs)`;
// the variable that a document gives the launcher: `$CAW` (SKILL.md), `$MCS` in documents written before the rename
const VARIABLE = String.raw`\$(?:CAW|MCS)|\$\{(?:CAW|MCS)\}`;
const PROGRAM = new RegExp(String.raw`^(?:${VARIABLE}|"\$(?:CAW|MCS)"|mcs|caw|${LAUNCHER})(?=\s|$)`);
const UNAMBIGUOUS = new RegExp(String.raw`^(?:${VARIABLE}|${LAUNCHER})(?=\s|$)`);
const PROMPT = /^(?:\$|PS[^>]*>)\s+/;
const FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
const CODE_SPAN = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;

// ---- extraction ---------------------------------------------------------------------------------------------------------

function blockCommands(lines, first) {
  const found = [];
  // a console block with prompts shows output too: only its prompted lines are commands
  const prompted = lines.some((line) => PROMPT.test(line.trim()));
  for (let i = 0; i < lines.length; i += 1) {
    const line = first + i;
    let text = lines[i].trim();
    // a trailing backslash (sh) or backtick (PowerShell) joins the next line
    while (/(?:^|\s)[\\`]$/.test(text) && i + 1 < lines.length) {
      i += 1;
      text = `${text.slice(0, -1).trimEnd()} ${lines[i].trim()}`;
    }
    if (prompted && !PROMPT.test(text)) continue;
    text = text.replace(PROMPT, '');
    if (PROGRAM.test(text)) found.push({ line, text, inline: false });
  }
  return found;
}

/** The inline code and the unambiguous plain lines of a paragraph that starts at line `first`. */
function proseCommands(lines, first) {
  const found = [];
  lines.forEach((raw, i) => {
    const text = raw.trim();
    if (UNAMBIGUOUS.test(text)) found.push({ line: first + i, text, inline: false });
  });
  const paragraph = lines.join('\n');
  for (const match of paragraph.matchAll(CODE_SPAN)) {
    // `\|` is how a pipe is written inside a table cell
    const text = match[2]
      .replaceAll(/\s*\n\s*/g, ' ')
      .replaceAll('\\|', '|')
      .trim();
    const program = PROGRAM.exec(text);
    if (program === null || program[0].length === text.length) continue;
    const line = first + paragraph.slice(0, match.index).split('\n').length - 1;
    found.push({ line, text, inline: true });
  }
  return found.sort((a, b) => a.line - b.line);
}

/** `{ line, text, inline }` of every command line of a Markdown document. */
export function extractCommands(markdown) {
  const lines = markdown.split(/\r?\n/);
  const found = [];
  let paragraph = [];
  let start = 0;
  const flush = () => {
    if (paragraph.length > 0) found.push(...proseCommands(paragraph, start));
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const fence = FENCE.exec(lines[i]);
    if (fence === null) {
      if (lines[i].trim() === '') flush();
      else {
        if (paragraph.length === 0) start = i + 1;
        paragraph.push(lines[i]);
      }
      continue;
    }
    flush();
    const closing = new RegExp(`^\\s*${fence[1][0]}{${fence[1].length},}\\s*$`);
    let end = i + 1;
    while (end < lines.length && !closing.test(lines[end])) end += 1;
    const tag = fence[2].trim().split(/\s+/)[0].toLowerCase();
    if (COMMAND_TAGS.has(tag)) found.push(...blockCommands(lines.slice(i + 1, end), i + 2));
    i = end;
  }
  flush();
  return found;
}

// ---- words --------------------------------------------------------------------------------------------------------------

/**
 * The words of a command line as `{ text, quoted }`, up to a comment, a pipe, a redirection or the next command. Inside the
 * brackets of a usage synopsis a `|` separates alternatives and is dropped; `<name>` is a placeholder, not a redirection.
 */
function tokenize(line) {
  const words = [];
  let text = '';
  let quoted = false;
  let depth = 0;
  const push = () => {
    if (text !== '' || quoted) words.push({ text, quoted });
    text = '';
    quoted = false;
  };
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const atStart = text === '' && !quoted;
    if (char === '"' || char === "'") {
      quoted = true;
      for (i += 1; i < line.length && line[i] !== char; i += 1) {
        if (char === '"' && line[i] === '\\' && line[i + 1] === '"') i += 1;
        text += line[i];
      }
    } else if (/\s/.test(char)) push();
    else if (char === '#' && atStart) break;
    else if (char === '<') {
      const placeholder = /^<[^<>|&;]*>/.exec(line.slice(i));
      if (placeholder === null) break;
      text += placeholder[0];
      i += placeholder[0].length - 1;
    } else if (depth === 0 && char === '>') {
      if (/^[0-9&]$/.test(text)) text = '';
      break;
    } else if (depth === 0 && (char === ';' || (atStart && (char === '|' || char === '&')))) break;
    else if (char === '|' && atStart) continue;
    else {
      if (char === '[' || char === '(') depth += 1;
      else if (char === ']' || char === ')') depth -= 1;
      text += char;
    }
  }
  push();
  return words;
}

/** An unquoted word without the brackets and the dots of a synopsis. */
const bare = (word) => (word.quoted ? word.text : word.text.replace(/^[[(]+/, '').replace(/(?:\.\.\.|[\])])+$/, ''));

const isPlaceholder = (text) => /^(?:<.*>|[A-Z][A-Z0-9_]*|\$.*|\.\.\.|…)$/.test(text);

/** `{ options, positionals, afterDashes }` of the words after the command, read with the option table of the command. */
function readArguments(words, options) {
  const given = [];
  const positionals = [];
  const afterDashes = [];
  for (let i = 0; i < words.length; i += 1) {
    const text = bare(words[i]);
    if (words[i].quoted && !text.startsWith('-')) positionals.push(text);
    else if (text === '--') {
      afterDashes.push(...words.slice(i + 1).map(bare));
      break;
    } else if (text.startsWith('-') && text.length > 1) {
      const long = text.startsWith('--');
      const [name, value] = long ? splitOption(text.slice(2)) : [text.slice(1), undefined];
      const option = options.find((o) => (long ? o.name === name : o.short === name));
      let missing = false;
      if (option?.type === 'string' && value === undefined) {
        const next = words[i + 1];
        if (next === undefined || (!next.quoted && bare(next).startsWith('--'))) missing = true;
        else i += 1;
      }
      given.push({ typed: long ? `--${name}` : text, option, missing });
    } else if (text !== '' && text !== '...') positionals.push(text);
  }
  return { options: given, positionals, afterDashes };
}

function splitOption(text) {
  const at = text.indexOf('=');
  return at === -1 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

// ---- validation ---------------------------------------------------------------------------------------------------------

const namesOf = (command) => [command.command, ...command.aliases];

function findCommand(catalogue, words) {
  for (let n = Math.min(words.length, 3); n >= 1; n -= 1) {
    const key = words.slice(0, n).join(' ');
    const command = catalogue.commands.find((c) => namesOf(c).includes(key));
    if (command !== undefined) return { command, consumed: n };
  }
  return null;
}

/** The commands that act on the app without a selector: the CLI says which in the text of `--user`. */
function appDefaults(catalogue) {
  const text = catalogue.globals.find((option) => option.name === 'user')?.description ?? '';
  return new Set(/the default of ([^)]*)\)/.exec(text)?.[1]?.split(/,\s*|\s+and\s+/) ?? []);
}

/** How many positional arguments the usage line of a command shows. */
function positionalsOf(command) {
  const synopsis = command.usage.split(' ').slice(1 + command.command.split(' ').length);
  return readArguments(tokenize(synopsis.join(' ')), command.options).positionals.length;
}

function problemsOf(words, catalogue, mention) {
  const first = words[0] === undefined ? undefined : bare(words[0]);
  if (first === undefined || first === '--version' || first === '--help' || first === '-h') return [];
  if (first.startsWith('-')) return [`expected a command, got option '${first}'`];

  const leading = [];
  for (const word of words) {
    const text = bare(word);
    if (word.quoted || text.startsWith('-')) break;
    leading.push(text);
  }
  // `enable|disable|status` names several commands at once: each of them is checked as a mention
  const at = leading.slice(0, 3).findIndex((word) => /^[a-z-]+(?:\|[a-z-]+)+$/.test(word));
  if (at !== -1) {
    return leading[at].split('|').flatMap((choice) => {
      const chosen = words.map((word, i) => (i === at ? { text: choice, quoted: false } : word));
      return problemsOf(chosen, catalogue, true);
    });
  }

  const found = findCommand(catalogue, leading);
  if (found === null) {
    if (isPlaceholder(first)) return [];
    // a group of commands (`mcs hooks`) may be mentioned, not run
    if (mention && catalogue.commands.some((c) => c.command.startsWith(`${leading.join(' ')} `))) return [];
    return [`unknown command '${first}'`];
  }
  const { command } = found;
  const name = command.command;
  const { options, positionals, afterDashes } = readArguments(words.slice(found.consumed), command.options);
  const problems = [];
  for (const { typed, option, missing } of options) {
    if (option === undefined) problems.push(`unknown option ${typed} of '${name}'`);
    else if (missing && !mention) problems.push(`option ${typed} of '${name}' needs a value`);
  }
  if (afterDashes.includes('--json')) {
    problems.push(`--json after -- is an argument of '${name}', not an option: put it before --`);
  }

  if (name === 'help') {
    const topic = [...positionals, ...afterDashes];
    // `command` is the word the synopsis of `help` itself uses for the topic
    const named = topic.length > 0 && !isPlaceholder(topic[0]) && topic[0] !== 'command';
    const known = !named || findCommand(catalogue, topic) !== null;
    if (!known) problems.push(`unknown command '${topic.join(' ')}'`);
  } else {
    const all = [...positionals, ...afterDashes.filter((word) => word !== '--json')];
    const max = positionalsOf(command);
    if (all.length > max) problems.push(`unexpected argument '${all[max]}' of '${name}'`);
  }

  const has = (option) => options.some((o) => o.option?.name === option);
  if (mention || has('help')) return problems;
  const app = has('user') || (appDefaults(catalogue).has(name) && !has('repo') && !has('root'));
  for (const option of command.options) {
    if (option.required && !has(option.name) && !(option.name === 'task' && app)) {
      problems.push(`${name} needs --${option.name}`);
    }
  }
  return problems;
}

/**
 * The problems of one command line, empty when it is valid. `mention`: the line only names a command, so a missing required
 * option or value is not a problem.
 */
export function validateCommand(line, catalogue, { mention = false } = {}) {
  const program = PROGRAM.exec(line.trim());
  if (program === null) return [];
  return problemsOf(tokenize(line.trim().slice(program[0].length)), catalogue, mention);
}

/** `<file>:<line>: <problem>` for every command line of a document. */
export function checkMarkdown(markdown, file, catalogue) {
  return extractCommands(markdown).flatMap(({ line, text, inline }) => {
    const mention = inline && !UNAMBIGUOUS.test(text);
    return validateCommand(text, catalogue, { mention }).map((problem) => `${file}:${line}: ${problem}`);
  });
}

// ---- the documents ------------------------------------------------------------------------------------------------------

const SKIPPED_FOLDERS = new Set(['docs/decisions', 'docs/design']);
const SKIPPED_NAMES = new Set(['node_modules', 'bundle']);

function entries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function markdownBelow(root, folder) {
  return entries(join(root, folder)).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (!entry.isDirectory()) return entry.name.endsWith('.md') ? [path] : [];
    return SKIPPED_FOLDERS.has(path) || SKIPPED_NAMES.has(entry.name) ? [] : markdownBelow(root, path);
  });
}

/** The documents of a repository root, sorted, with forward slashes. */
export function documentsOf(root) {
  const readmes = entries(root)
    .filter((entry) => entry.isFile() && /^README.*\.md$/.test(entry.name))
    .map((entry) => entry.name);
  return [...readmes, ...markdownBelow(root, 'docs'), ...markdownBelow(root, 'skills')].sort();
}

// ---- CLI ----------------------------------------------------------------------------------------------------------------

function parseArguments(argv) {
  const options = { root: resolve(RUNTIME_ROOT, '..'), cliEntry: DEFAULT_CLI };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1] !== undefined) options.root = resolve(argv[++i]);
    else if (argv[i] === '--cli' && argv[i + 1] !== undefined) options.cliEntry = resolve(argv[++i]);
    else return null;
  }
  return options;
}

async function main(argv) {
  const options = parseArguments(argv);
  if (options === null) {
    console.error('usage: node scripts/doc-commands.mjs [--root <skill folder>] [--cli <entry>]');
    return 2;
  }
  let catalogue;
  try {
    catalogue = await loadCatalogue(options.cliEntry);
  } catch (error) {
    console.error(
      `doc-commands: ${error instanceof Error ? error.message : String(error)}; is the runtime built (\`npm run build\`)?`,
    );
    return 1;
  }
  const documents = documentsOf(options.root);
  const problems = documents.flatMap((path) =>
    checkMarkdown(readFileSync(join(options.root, ...path.split('/')), 'utf8'), path, catalogue),
  );
  for (const problem of problems) console.error(problem);
  console.log(`doc-commands: ${documents.length} documents, ${problems.length} problems`);
  return problems.length > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
