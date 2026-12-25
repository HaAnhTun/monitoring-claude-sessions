// The discovery and registry rows of the catalogue (06 6.3: S25, S26, S28, S33): registry entries of every kind with a key
// decoy beside each, launch directories that are hard to map to a project folder (02 5.1), and two repos over one Claude
// home.
import { mkdirSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';

import { writeRegistryEntry, type RegistryEntryFixture } from '../registry.ts';
import { projectDirName } from '../transcript.ts';
import { buildRepo } from '../workspace.ts';
import { begin, toolRound } from './importer.ts';
import {
  scenarioPrompt,
  type BuiltScenario,
  type ScenarioId,
  type ScenarioInstance,
  type ScenarioPlan,
  type ScenarioResult,
  type SessionPlan,
  type UsageTotals,
} from './types.ts';

/** A session of one finished tool call; `ended` says whether its turn was closed. */
function session(
  id: ScenarioId,
  key: string,
  ageS: number,
  lifecycle: SessionPlan['lifecycle'],
  ended: boolean,
): SessionPlan {
  return {
    key,
    ageS,
    lifecycle,
    script: (b) => {
      begin(b, id, `the ${key} session`, `_${key}`);
      if (ended) b.turnEnd();
    },
  };
}

// ---- S25: the registry ---------------------------------------------------------------------------------------------------

/** Above the largest process id of Linux and macOS, and far above what Windows hands out. */
const DEAD_PID = 2_000_000_000;
/** A process that lives as long as the machine does: `System` on Windows, `init` elsewhere. */
export const SYSTEM_PID = process.platform === 'win32' ? 4 : 1;

/**
 * The distinct processes a live registry row may name, the caller's first: `pid` (default this process), `morePids`, the
 * system process and, only when the caller gave no `morePids`, the parent of this process. A caller that does not outlive
 * the files (the command line) gives `pid` and `morePids`, so that no row names itself or a parent that may be as
 * short-lived. The builder probes none of them.
 */
export function livePidsOf({ pid, morePids }: { pid?: number; morePids?: readonly number[] }): number[] {
  return [
    ...new Set([pid ?? process.pid, ...(morePids ?? []), SYSTEM_PID, ...(morePids ? [] : [process.ppid])]),
  ].filter((candidate) => candidate > 0);
}

type RegistryRow = Pick<RegistryEntryFixture, 'status' | 'kind' | 'waitingFor'>;

const S25_ENTRIES: Readonly<Record<string, RegistryRow & { live: boolean }>> = {
  waiting: { live: true, status: 'waiting', kind: 'interactive', waitingFor: 'permission prompt' },
  idle: { live: true, status: 'idle', kind: 'interactive' },
  background: { live: true, status: 'busy', kind: 'bg' },
  // like `idle`, but no process: the entry counts for nothing
  dead: { live: false, status: 'idle', kind: 'interactive' },
};

/**
 * One entry per session, each in its own `<pid>.json` with a `<pid>.key` decoy. Every live entry names its own process of
 * `livePidsOf`; the plan states how many it needs, so the build has refused before a file is written when there are fewer.
 */
function registry({ result, nowMs, livePids }: BuiltScenario): ScenarioResult {
  let taken = 0;
  for (const { key, sessionId } of result.sessions) {
    const row = S25_ENTRIES[key];
    if (row === undefined) throw new Error(`S25: no registry row for session ${key}`);
    const { live: alive, ...fields } = row;
    let entryPid = DEAD_PID;
    if (alive) {
      const own = livePids[taken];
      if (own === undefined) throw new Error(`S25: no running process left for session ${key}`);
      entryPid = own;
      taken += 1;
    }
    writeRegistryEntry(
      result.claudeHome,
      {
        pid: entryPid,
        sessionId,
        cwd: '/FIXTURE/scenarios/s25',
        startedAt: nowMs - 3_600_000,
        updatedAt: nowMs - 60_000,
        ...fields,
      },
      { keyDecoy: true, mtimeMs: nowMs },
    );
  }
  return result;
}

// ---- S26: the project mapping ---------------------------------------------------------------------------------------------

const S26_CWD = String.raw`C:\FIXTURE\s26 work.v2`;
/** The same folder as Windows names it when the drive letter was typed in lower case. */
const S26_LOWER = `c${S26_CWD.slice(1)}`;
const S26_SUBFOLDER = `${S26_CWD}\\sub dir.d`;

// ---- S33: two repos -------------------------------------------------------------------------------------------------------

function sum(a: UsageTotals, b: UsageTotals): UsageTotals {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheCreation: a.cacheCreation + b.cacheCreation,
    turns: a.turns + b.turns,
  };
}

/** Moves the session `b` into the project folder of a second repo. Both configurations have the same rules. */
function secondRepo({ result, root }: BuiltScenario): ScenarioResult {
  const { repo } = buildRepo(join(root, 'repo-b'));
  const projectDir = join(result.claudeHome, 'projects', 'FIXTURE-s33-b');
  mkdirSync(projectDir, { recursive: true });
  const sessions = result.sessions.map((s) => {
    if (s.key !== 'b') return s;
    const transcriptPath = join(projectDir, basename(s.transcriptPath));
    renameSync(s.transcriptPath, transcriptPath);
    return { ...s, transcriptPath };
  });
  const instance = (key: string, own: { repo: string; projectDir: string }): ScenarioInstance => {
    const usage = result.expected.sessions[key]?.usageTotal;
    if (usage === undefined) throw new Error(`S33: no expectation for session ${key}`);
    return {
      ...own,
      configJson: { ...result.configJson, repo: own.repo, transcripts_dir: own.projectDir },
      sessions: [key],
      instanceUsage: sum({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 0 }, usage),
    };
  };
  return {
    ...result,
    sessions,
    instances: [
      instance('a', { repo: result.repo, projectDir: result.projectDir }),
      instance('b', { repo, projectDir }),
    ],
  };
}

export const DISCOVERY_PLANS: readonly ScenarioPlan[] = [
  {
    id: 'S25',
    title: 'registry entries',
    liveProcesses: Object.values(S25_ENTRIES).filter((row) => row.live).length,
    sessions: [
      session('S25', 'waiting', 300, 'waiting_input', true), // S-6b
      session('S25', 'idle', 600, 'waiting_input', true), // S-8b
      session('S25', 'background', 300, 'working', false), // S-7e: the process lives
      // S-8e: an entry whose process is gone is not live; S-5 needs the pid of a hook, which a registry file is not
      session('S25', 'dead', 600, 'turn_ended', true),
    ],
    finish: registry,
  },
  {
    id: 'S26',
    title: 'project mapping',
    cwd: S26_CWD,
    project: projectDirName(S26_CWD),
    sessions: [
      session('S26', 'upper', 600, 'turn_ended', true),
      { ...session('S26', 'lower', 660, 'turn_ended', true), cwd: S26_LOWER },
      {
        key: 'moved',
        ageS: 720,
        lifecycle: 'turn_ended',
        script: (b) => {
          begin(b, 'S26', 'a session that moves into a subfolder', '_moved');
          b.cwd(S26_SUBFOLDER);
          toolRound(b, 'msg_fixture_S26_sub', 1);
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S28',
    title: 'a project path that contains workflows',
    cwd: '/FIXTURE/workflows/s28',
    project: '-FIXTURE-workflows-s28',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S28', 'one plain agent in a folder named workflows'));
          b.agentLaunch({ agentId: 'a0000000000000028', background: false });
          b.turnEnd();
        },
        agents: [
          {
            key: 'a0000000000000028',
            ageS: 600,
            meta: { agentType: 'general-purpose', description: 'FIXTURE agent task' },
            script: (b) => {
              b.user('FIXTURE agent task');
              b.assistant({ messageId: 'msg_fixture_S28_agent' });
            },
          },
        ],
      },
    ],
  },
  {
    id: 'S33',
    title: 'two instances',
    project: 'FIXTURE-s33-a',
    sessions: [session('S33', 'a', 600, 'turn_ended', true), session('S33', 'b', 600, 'turn_ended', true)],
    finish: secondRepo,
  },
];
