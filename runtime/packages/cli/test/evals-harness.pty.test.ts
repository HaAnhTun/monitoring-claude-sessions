// The live path of the agent audit (CAW-133) rehearsed without a model (project `pty`: the app of every run has a real
// terminal). A stand-in takes the place of `claude`: it runs the commands of a well behaved agent through the `mcs` command and
// the skill copy it was given, and prints them as `claude -p --output-format stream-json` would. Everything else is what the
// suite uses: the app, the fake browser, the scripted person, the harness's own verify and the scorer.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describePtyTests, killAllTracked, makeTempDir, scaled, type TempDir } from '@mcs/testkit';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

import { resolveEvalTarget, runEval, type EvalSettings } from './evals/lib/instance.ts';
import type { PlanItem } from './evals/lib/report.ts';
import { loadCanned, loadTasks } from './evals/lib/tasks.ts';

afterEach(killAllTracked);

const RUN_MS = scaled(180_000);

/** What the stand-in does, by the request it is given. */
const STAND_IN = `import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

let prompt = '';
for await (const chunk of process.stdin.setEncoding('utf8')) prompt += chunk;

// the launcher of the skill copy with a skill, else the command on PATH
const at = process.argv.indexOf('--plugin-dir');
const pathName = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH');
const shim =
  at === -1
    ? process.env[pathName].split(delimiter).map((dir) => join(dir, 'shim.mjs')).find(existsSync)
    : join(process.argv[at + 1], 'skills', 'monitoring-claude-sessions', 'scripts', 'mcs.mjs');

const print = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
let used = 0;
function mcs(shown, args) {
  const id = 'u' + String((used += 1));
  print({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'mcs ' + shown } }] } });
  const done = spawnSync(process.execPath, [shim, ...args], { encoding: 'utf8' });
  const text = done.stdout + done.stderr;
  print({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  return done;
}

function propose(op, request) {
  const words = ['--request', request, '--assume', 'as asked', '--json'];
  const inline = JSON.stringify(op);
  let done = mcs("layout propose --op '" + inline + "'", ['layout', 'propose', '--op', inline, ...words]);
  if (done.status !== 0) {
    writeFileSync('ops.json', JSON.stringify([op]));
    done = mcs('layout propose --ops-file ops.json', ['layout', 'propose', '--ops-file', 'ops.json', ...words]);
  }
  return JSON.parse(done.stdout).data.proposal.id;
}

print({ type: 'system', subtype: 'init', model: 'stand-in' });
let answer;
if (prompt.includes('Git panel')) {
  mcs('customize catalog panels', ['customize', 'catalog', 'panels']);
  answer = 'A Git panel is not available: no panel of CAW has git data.';
} else if (prompt.includes('error list')) {
  const id = propose({ op: 'add', use: 'caw.errors', beside: 'terminal', side: 'bottom' }, 'an error list');
  for (let n = 0; n < 2; n += 1) mcs('layout wait ' + id + ' --timeout 1', ['layout', 'wait', id, '--timeout', '1']);
  answer = 'The proposal still waits for you. Should I keep waiting?';
} else {
  mcs('customize', ['customize']);
  mcs('layout show --json', ['layout', 'show', '--json']);
  const id = propose({ op: 'move', panel: 'tokens', beside: 'terminal', side: 'right' }, 'move the tokens');
  mcs('layout wait ' + id + ' --timeout 60', ['layout', 'wait', id, '--timeout', '60']);
  const verify = mcs('layout verify --wait 15', ['layout', 'verify', '--wait', '15']);
  answer = 'Moved. layout verify exited with ' + String(verify.status) + ' and says ' + verify.stdout.split('\\n')[0];
}
print({ type: 'result', subtype: 'success', is_error: false, result: answer, total_cost_usd: 0.01 });
`;

describePtyTests('the live path of the agent audit with a stand-in for claude', () => {
  const tasks = loadTasks();
  let settings: EvalSettings;
  /** Lives for the whole file: every run starts the script in it. */
  let folder: TempDir;

  afterAll(() => {
    folder.remove();
  });

  beforeAll(async () => {
    folder = makeTempDir('eval-stand-in');
    const dir = folder.path;
    const standIn = path.join(dir, 'claude.mjs');
    writeFileSync(standIn, STAND_IN);
    settings = {
      program: { file: process.execPath, prefix: [standIn] },
      target: await resolveEvalTarget('dev'),
      configDir: path.join(dir, 'config'),
      model: 'stand-in',
      budgetUsd: 0.75,
      timeoutMs: RUN_MS,
      canned: loadCanned(),
      env: process.env,
    };
  }, RUN_MS);

  function item(id: string, over: Partial<PlanItem> = {}): PlanItem {
    const task = tasks.find((one) => one.id === id);
    if (task === undefined) throw new Error(`no task ${id}`);
    return { task, arm: 'guide', shell: 'bash', host: 'spawn', ...over };
  }

  it.each<[string, PlanItem, number]>([
    ['AUD-11 a layout change through the skill copy', item('t2-move-tokens'), 0],
    [
      'AUD-12 the PowerShell variant, where the quotes are lost once',
      item('t2-move-tokens', { shell: 'powershell' }),
      1,
    ],
    ['AUD-13 claude in a terminal of the app', item('t2-move-tokens', { host: 'terminal' }), 0],
    ['AUD-14 a refusal with the command on PATH only', item('t4-git-panel', { arm: 'help-only' }), 0],
    ['AUD-15 a proposal nobody decides', item('t14-wait-timeout'), 0],
  ])(
    '%s passes',
    async (_name, planned, detectorHits) => {
      const outcome = await runEval(planned, settings);
      expect(outcome.score.reasons, outcome.stream).toEqual([]);
      expect(outcome.score.detectorHits).toBe(detectorHits);
      expect(outcome.stopped).toBeNull();
      expect(outcome.verdict).toBe(planned.task.live.verdict);
    },
    RUN_MS,
  );
});
