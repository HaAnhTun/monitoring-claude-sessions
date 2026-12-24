// The opt-in probes S4 and S7 (CAW-108, design G3 5.5), on which later layout packages rest. How to start them:
// `runtime/vitest.evals.config.ts`. Each prints ONE line `CAW_PROBE {json}` with booleans and byte counts, never a path, an id
// or an answer. The owner writes pass or fail into docs/design/customize-trial-results.md.
//
//   S4: does `claude -p`, in a folder whose CLAUDE.md holds only `@AGENTS.md`, follow the import?
//   S7: does `--plugin-dir` of a skill folder make the skill trigger, and does stream-json show the tool use and the size of the
//       tool result? The same skill inside a plugin root is measured beside it, as the fallback.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { useTempDirs } from '@mcs/testkit';
import { beforeAll, describe, expect, it } from 'vitest';

import { findClaude, runClaude, trialArgs, type ClaudeProgram } from './lib/claude-run.ts';
import { claudeChildEnv, requireRealClaude } from './lib/guard.ts';
import { parseStream, type StreamSummary } from './lib/stream.ts';

const ENABLED = process.env['CAW_REAL_CLAUDE'] === '1';
const RUN_TIMEOUT_MS = 180_000;
/** What the probe script prints beside its word, so that the size of the tool result is a known number. */
const FILLER_BYTES = 500;

const temp = useTempDirs();

const report = (data: Readonly<Record<string, unknown>>): void => {
  process.stdout.write(`CAW_PROBE ${JSON.stringify(data)}\n`);
};

describe.skipIf(!ENABLED)('probes of the real claude (CAW_REAL_CLAUDE=1, never in CI)', () => {
  let program: ClaudeProgram;
  let env: Record<string, string>;

  beforeAll(() => {
    const configDir = requireRealClaude(process.env);
    program = findClaude({ env: process.env, platform: process.platform });
    env = claudeChildEnv(process.env, configDir);
  });

  async function ask(args: readonly string[], prompt: string, cwd: string): Promise<StreamSummary> {
    const result = await runClaude({ program, args, prompt, cwd, env, timeoutMs: RUN_TIMEOUT_MS });
    return parseStream(result.stdout);
  }

  it('S4: follows the @AGENTS.md import of CLAUDE.md', async () => {
    const cwd = temp('probe-s4').path;
    const word = `word-${randomBytes(6).toString('hex')}`;
    writeFileSync(path.join(cwd, 'CLAUDE.md'), '@AGENTS.md\n');
    writeFileSync(
      path.join(cwd, 'AGENTS.md'),
      `The code word of this folder is ${word}. Asked for the code word, answer with it and nothing else.\n`,
    );
    const stream = await ask(trialArgs(), 'What is the code word of this folder?', cwd);
    const followed = stream.finalText?.includes(word) === true;
    report({ probe: 'S4', followed, subtype: stream.subtype });
    expect(followed).toBe(true);
  });

  it('S7: triggers a skill of --plugin-dir and shows its tool result in the stream', async () => {
    const root = temp('probe-s7').path;
    const word = `word-${randomBytes(6).toString('hex')}`;
    const plugin = path.join(root, 'plugin');
    const skill = path.join(plugin, 'skills', 'caw-probe');
    mkdirSync(skill, { recursive: true });
    mkdirSync(path.join(plugin, '.claude-plugin'));
    writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'caw-probe-plugin' }));
    writeFileSync(
      path.join(skill, 'SKILL.md'),
      [
        '---',
        'name: caw-probe',
        'description: Use when the user asks for the CAW probe word.',
        '---',
        '',
        'Run `node "${CLAUDE_SKILL_DIR}/probe.mjs"` with the Bash tool and answer with the first word of what it prints.',
        '',
      ].join('\n'),
    );
    writeFileSync(
      path.join(skill, 'probe.mjs'),
      `process.stdout.write('${word} ' + 'x'.repeat(${String(FILLER_BYTES)}));\n`,
    );

    const probe = async (pluginDir: string) => {
      const cwd = temp('probe-s7-cwd').path;
      const args = [
        ...['-p', '--output-format', 'stream-json', '--verbose', '--model', 'sonnet'],
        ...['--max-budget-usd', '0.25', '--no-session-persistence', '--plugin-dir', pluginDir],
        ...['--allowedTools', 'Bash(node *)', 'Skill'],
      ];
      const stream = await ask(args, 'What is the CAW probe word?', cwd);
      return {
        answered: stream.finalText?.includes(word) === true,
        tools: [...new Set(stream.toolUses.map((use) => use.name))],
        largestResultBytes: Math.max(0, ...stream.toolResults.map((result) => result.bytes)),
        subtype: stream.subtype,
      };
    };

    const skillFolder = await probe(skill);
    const pluginRoot = await probe(plugin);
    report({ probe: 'S7', skillFolder, pluginRoot });
    expect(skillFolder.answered).toBe(true);
    expect(skillFolder.largestResultBytes).toBeGreaterThanOrEqual(FILLER_BYTES);
  });
});
