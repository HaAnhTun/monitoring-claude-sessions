// `term status`, `term ls`, `term audit` and `term pause` (ADR 0119): the reading side of agent control from a shell, and the
// stop. All act on the app only and print their `--json` envelope when stdout is not a terminal, for a program that reads them.
// Option tables and rendering only; the operations are `ops.term` of the engine. A name, a label or a note comes from an agent
// or a folder and is shown as such, on one line.
import { opsTerm } from '@mcs/engine';
import {
  CONTROL_LIMITS,
  type ControlAuditLine,
  type ControlSessionView,
  type ControlStateBrief,
  type TermAuditData,
  type TermStatusData,
} from '@mcs/shared';

import type { CommandDefinition } from '../main.ts';
import { cell, isoShort } from './sessions-list.ts';

/** What the `term` commands have in common. */
export const TERM_COMMAND = {
  defaultScope: 'user',
  userOnly: true,
  machineOutput: true,
} as const satisfies Partial<CommandDefinition>;

const AUDIT_DEFAULT_LINES = 50;

const plural = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

/** `blocked (permission)`: the readiness of a session and why. */
export function readinessText(state: ControlStateBrief): string {
  return state.reason === null ? state.readiness : `${state.readiness} (${state.reason})`;
}

export function statusLines(data: TermStatusData): string[] {
  const lines = [`agent control: ${data.mode}, ${plural(data.grants, 'grant')}`];
  const { whoami } = data;
  if (whoami === null) return lines;
  const { grant } = whoami;
  const { budgets, used } = grant;
  lines.push(
    `this grant: ${cell(grant.label, 40)}, ${grant.verbs.join(', ')}, ends ${isoShort(grant.expiresAt)}`,
    `used: sessions ${String(used.children)}/${String(budgets.maxChildren)} (live ${String(used.live)}/${String(budgets.maxLive)}), prompts ${String(used.prompts)}/${String(budgets.maxPrompts)}`,
  );
  if (!whoami.promptsEnabled) lines.push('typed prompts are not enabled in this build');
  if (whoami.launchUnprompted) lines.push('new sessions would start without permission prompts, or with hooks off');
  return lines;
}

export function sessionLines(sessions: readonly ControlSessionView[]): string[] {
  if (sessions.length === 0) return ['no sessions in the scope of this grant'];
  return sessions.flatMap((session) => {
    const last = session.lastPrompt === null ? '' : `  ${session.lastPrompt.token}`;
    const line = `${session.name}  ${session.role}  ${cell(session.folder, 64)}  ${readinessText(session.state)}${last}`;
    return session.note === null ? [line] : [line, `  note (untrusted): ${cell(session.note, 160)}`];
  });
}

export function auditLines(lines: readonly ControlAuditLine[]): string[] {
  if (lines.length === 0) return ['no audit lines'];
  return lines.map((line) => {
    const parts = [isoShort(line.t), String(line.seq), line.verb, line.outcome];
    if (line.label !== null) parts.push(`grant ${cell(line.label, 40)}`);
    if (line.session !== null) parts.push(`session ${line.session}`);
    if (line.bytes !== null) parts.push(`${String(line.bytes)} bytes`);
    if (line.count > 1) parts.push(`${String(line.count)} calls`);
    return parts.join('  ');
  });
}

/** The line under the audit when its chain holds, or the warning when it does not or was not checked. */
function chainReport(chain: TermAuditData['chain']): { text: string[]; warnings: string[] } {
  if (chain === null) {
    return { text: [], warnings: ['the chain of the audit was not checked: its files could not be read'] };
  }
  const { checked, broken, first } = chain;
  if (first === null) {
    const text = checked === 0 ? [] : [`chain: ${plural(checked, 'line')} kept, each follows the line before it`];
    return { text, warnings: [] };
  }
  const where = `line ${String(first.line)} of ${first.file}`;
  return {
    text: [],
    warnings: [
      `the chain of the audit is broken: ${String(broken)} of ${plural(checked, 'line')} are unreadable or do not follow the line before them, the first is ${where}`,
    ],
  };
}

export function makeCommands(
  ops: Pick<typeof opsTerm, 'status' | 'list' | 'audit' | 'pause'> = opsTerm,
): Record<'status' | 'ls' | 'audit' | 'pause', CommandDefinition> {
  return {
    status: {
      ...TERM_COMMAND,
      name: 'term status',
      summary: 'show whether agent control is on and, with CAW_GRANT, what the grant allows',
      synopsis: '',
      options: {},
      async run(ctx) {
        const { data, warnings } = await ops.status(ctx.op);
        return { data, text: statusLines(data), warnings };
      },
    },
    ls: {
      ...TERM_COMMAND,
      name: 'term ls',
      summary: 'list the sessions the grant may use, with whether each takes a prompt',
      synopsis: '',
      options: {},
      async run(ctx) {
        const data = await ops.list(ctx.op);
        return { data, text: sessionLines(data.sessions) };
      },
    },
    audit: {
      ...TERM_COMMAND,
      name: 'term audit',
      summary: 'show the newest lines of the agent control audit (metadata only; works without the app)',
      synopsis: '[--last N]',
      options: {
        last: {
          type: 'string',
          valueName: 'N',
          integer: [1, CONTROL_LIMITS.auditTailMax],
          description: `at most this many lines (default ${String(AUDIT_DEFAULT_LINES)})`,
        },
      },
      async run(ctx) {
        const data = await ops.audit(ctx.op, { last: ctx.args.int('last') ?? AUDIT_DEFAULT_LINES });
        const chain = chainReport(data.chain);
        return { data, text: [...auditLines(data.lines), ...chain.text], warnings: chain.warnings };
      },
    },
    pause: {
      ...TERM_COMMAND,
      name: 'term pause',
      summary: 'stop agent control at once: every grant is revoked; no session is ended',
      synopsis: '',
      options: {},
      async run(ctx) {
        const data = await ops.pause(ctx.op);
        return {
          data,
          text: ['agent control is paused: every grant is revoked and every wait ended; the sessions keep running'],
        };
      },
    },
  };
}

const COMMANDS = makeCommands();

export const statusCommand: CommandDefinition = COMMANDS.status;
export const lsCommand: CommandDefinition = COMMANDS.ls;
export const auditCommand: CommandDefinition = COMMANDS.audit;
export const pauseCommand: CommandDefinition = COMMANDS.pause;
