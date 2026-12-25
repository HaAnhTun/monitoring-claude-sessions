// The executed guide (ADR 0128, 0130): the commands that the guide template, the router of the skill, the home text and the
// recipes name exist in this version, with their options and choices.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { CLI_NAME } from '@mcs/shared';
import { skillFolder } from '@mcs/testkit';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  FORBIDDEN_VERBS,
  commandProblems,
  commandSpans,
  commandTable,
  type CommandTable,
} from '../../test/support/command-lint.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const SKILL = skillFolder();
const read = (file: string): string => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

/** The customization section of `SKILL.md`, up to the next section. */
const routerOf = (skill: string): string =>
  /^## Customizing the workspace[^\n]*\n[\s\S]*?(?=^## )/m.exec(skill)?.[0] ?? '';

/** The template without its `;;` comments, which are not printed. */
const template = (file: string): string =>
  read(path.join(REPO, 'docs', 'customization', file))
    .split('\n')
    .filter((line) => !line.startsWith(';;'))
    .join('\n');

const recipes = path.join(SKILL, 'examples', 'recipes');

let table: CommandTable;
beforeAll(async () => {
  table = await commandTable();
}, 60_000);

const problemsOf = (text: string, prefix: string): string[] =>
  commandSpans(text, prefix).flatMap((words) => commandProblems(table, words));

describe('the lint itself', () => {
  it('cuts a command at the end of its sentence and keeps quoted text whole', () => {
    const text = 'run x layout wait PID --timeout 90      then (all: x customize catalog limits).';
    expect(commandSpans(text, 'x')).toEqual([
      ['layout', 'wait', 'PID', '--timeout', '90'],
      ['customize', 'catalog', 'limits'],
    ]);
    expect(commandSpans(`x layout propose --op '{"a": 1, "b": 2}' --request "go; now." ...`, 'x')).toEqual([
      ['layout', 'propose', '--op', '{"a": 1, "b": 2}', '--request', 'go; now.', '...'],
    ]);
  });

  it.each([
    ['layout apply PID', /no command/],
    ['layout wait PID --wait-approval 90', /no option --wait-approval/],
    ['layout propose --viewport 1x1', /no choice of --viewport/],
    ['layout wait PID --timeout', /needs a value/],
    ['customize catalog mods', /no section/],
    ['customize schema themes', /no schema/],
    ['layout status now', /takes no argument/],
  ])('refuses %s', (command, problem) => {
    expect(commandProblems(table, command.split(' ')).join('\n')).toMatch(problem);
  });
});

describe('the texts an agent reads name real commands', () => {
  it.each([
    ['the guide', () => template('guide.md'), '{{cli}}'],
    ['the data panel section', () => template('data-panels.md'), '{{cli}}'],
    ['the home AGENTS.md', () => template('home-agents.md'), '{{cli}}'],
    ['the router of the skill', () => routerOf(read(path.join(SKILL, 'SKILL.md'))), '$CAW'],
  ])('%s', (_name, text, prefix) => {
    expect(commandSpans(text(), prefix).length).toBeGreaterThan(2);
    expect(problemsOf(text(), prefix)).toEqual([]);
    expect(text()).not.toMatch(FORBIDDEN_VERBS);
  });

  it('every recipe', () => {
    const files = readdirSync(recipes).filter((name) => name.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = read(path.join(recipes, file));
      expect(problemsOf(text, '$CAW'), file).toEqual([]);
      expect(text, file).not.toMatch(FORBIDDEN_VERBS);
      // the launcher variable of SKILL.md is the one spelling: a bare name would not be on the PATH
      expect(commandSpans(text, CLI_NAME), file).toEqual([]);
    }
  });
});
