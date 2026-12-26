// `layout propose` (ADR 0129): the one way to ask for a change. It takes exactly one of `--op`, `--ops-file`, `--doc` and
// `--example`, judges the candidate, and stages a proposal that the person applies or rejects in the browser. A finding of
// severity error stages nothing. There is no apply, undo, reset, switch, edit, amend or rebase: a proposal that went stale
// is answered by proposing again. `--wait` then waits as `layout wait` does.
import { McsError } from '@mcs/shared';
import { LAYOUT_VIEWPORTS, type LayoutStageData, type LayoutWaitData } from '@mcs/shared/customize';
import { FindingSchema, type Finding } from '@mcs/shared/layout';

import {
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS,
  sleepFor,
  waitDataOf,
  waitExitCodeOf,
  waitForDecision,
  type Timing,
} from '../../layout/approval-wait.ts';
import type { Stdin } from '../../layout/input.ts';
import type { LayoutOps, LayoutState } from '../../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../../layout/real-ops.ts';
import {
  previewLine,
  previewUrlOf,
  proposalViewOf,
  renderAutofixed,
  renderFindings,
  renderProposal,
  renderWait,
  waitCommandOf,
  wireframeOf,
} from '../../layout/render.ts';
import { checkOneSource, checkWords, prepareChange, type ChangeSource } from '../../layout/stage.ts';
import type { CommandContext, CommandDefinition, CommandResult } from '../../main.ts';

const NO_REQUEST = 'the person will not see what you were asked: pass --request "..."';
const DISABLED = 'customization is off: the person turns it on in the app before a proposal can be applied';
const SECONDS = /^[0-9]{1,3}$/;

/** `--wait` alone is the default; a number after it is the seconds. */
function waitSecondsOf(ctx: CommandContext): number | null {
  const [given, ...more] = ctx.args.positionals;
  const waits = ctx.args.flag('wait');
  // `--assume "a" "b"` reads "b" as an argument of its own: the usage error says how to give several
  const stray = more.length > 0 || (given !== undefined && !(waits && SECONDS.test(given)));
  if (stray && ctx.args.strings('assume').length > 0) {
    throw new McsError('USAGE', '--assume takes one text: repeat the flag for each thing you decided');
  }
  if (more.length > 0) throw new McsError('USAGE', `unexpected argument '${more[0] ?? ''}'`);
  if (!waits) {
    if (given === undefined) return null;
    throw new McsError('USAGE', 'layout propose takes no argument; the change is given with an option');
  }
  if (given === undefined) return WAIT_DEFAULT_SECONDS;
  const seconds = Number(given);
  if (!SECONDS.test(given) || seconds < 1 || seconds > WAIT_MAX_SECONDS) {
    throw new McsError('USAGE', `--wait takes seconds from 1 to ${String(WAIT_MAX_SECONDS)}`);
  }
  return seconds;
}

type Viewport = LayoutStageData['viewport'];

const notStaged = (viewport: Viewport): LayoutStageData => ({
  staged: false,
  unchanged: false,
  proposal: null,
  findings: [],
  autofixed: [],
  viewport,
  wireframe: null,
  preview: { url: null },
  next: null,
  wait: null,
});

function refusal(viewport: Viewport, findings: readonly Finding[], autofixed: readonly Finding[]): CommandResult {
  const data: LayoutStageData = { ...notStaged(viewport), findings: [...findings], autofixed: [...autofixed] };
  const text = [...renderAutofixed(autofixed), ...renderFindings('proposal', findings), 'nothing was staged'];
  return { data, text, exitCode: 1 };
}

/** The findings of a refusal of the store, which judged again because the layout moved since it was read. */
function findingsOfRefusal(error: unknown): Finding[] | null {
  if (!(error instanceof McsError) || error.code !== 'LAYOUT_INVALID') return null;
  const reason = error.details?.['reason'];
  const found = FindingSchema.array().safeParse(error.details?.['findings']);
  return reason === 'layout_invalid' && found.success ? found.data : null;
}

const staticWarnings = (state: LayoutState, request: string | undefined): string[] => [
  ...(request === undefined || request.trim() === '' ? [NO_REQUEST] : []),
  ...(state.enabled ? [] : [DISABLED]),
];

export interface ProposeDeps {
  readonly sleep?: Timing['sleep'];
  readonly stdin?: Stdin;
}

export function makeProposeCommand(ops: LayoutOps = REAL_LAYOUT_OPS, deps: ProposeDeps = {}): CommandDefinition {
  return {
    name: 'layout propose',
    summary:
      'stage a change that the person applies or rejects in the browser (no apply, undo, reset, switch, edit, amend or rebase: propose again)',
    synopsis:
      '(--op JSON ... | --ops-file FILE|- | --doc FILE|- | --example NAME) --request TEXT [--assume TEXT]... [--fix] [--viewport WxH] [--wait [SECONDS]]',
    options: {
      op: {
        type: 'string',
        valueName: 'JSON',
        multiple: true,
        conflictsWith: ['ops-file', 'doc', 'example'],
        description: 'one operation on the applied layout; repeat the flag for more',
      },
      'ops-file': {
        type: 'string',
        valueName: 'FILE',
        conflictsWith: ['doc', 'example'],
        description: 'a JSON array of operations; - reads standard input',
      },
      doc: {
        type: 'string',
        valueName: 'FILE',
        conflictsWith: ['example'],
        description: 'a whole layout document; - reads standard input',
      },
      example: { type: 'string', valueName: 'NAME', description: 'a shipped example (customize catalog examples)' },
      request: { type: 'string', valueName: 'TEXT', description: "the person's words; shown to them" },
      assume: {
        type: 'string',
        valueName: 'TEXT',
        multiple: true,
        description: 'what you decided yourself; repeat the flag for more',
      },
      fix: { type: 'boolean', description: 'apply the certain repairs of the findings to the proposal' },
      viewport: {
        type: 'string',
        valueName: 'WxH',
        choices: LAYOUT_VIEWPORTS,
        description: 'the window of the picture (default 1440x900)',
      },
      wait: {
        type: 'boolean',
        description: `then wait for the person; seconds may follow (default ${String(WAIT_DEFAULT_SECONDS)}, at most ${String(WAIT_MAX_SECONDS)})`,
      },
    },
    // more than the seconds of `--wait`, so that `--assume "a" "b"` gets the message that names the flag
    positionals: { max: 16 },
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const waitSeconds = waitSecondsOf(ctx);
      const source: ChangeSource = {
        ops: ctx.args.strings('op'),
        opsFile: ctx.args.string('ops-file'),
        doc: ctx.args.string('doc'),
        example: ctx.args.string('example'),
        fix: ctx.args.flag('fix'),
      };
      checkOneSource(source);
      const request = ctx.args.string('request');
      const assumptions = ctx.args.strings('assume');
      checkWords(request, assumptions);
      const viewport = LAYOUT_VIEWPORTS.find((one) => one === ctx.args.string('viewport')) ?? LAYOUT_VIEWPORTS[0];

      const state = await ops.state(ctx.op);
      const prepared = await prepareChange(ops, ctx.op, state, source, deps.stdin);
      if (prepared.kind === 'refused') return refusal(viewport, prepared.findings, prepared.autofixed);

      let staged;
      try {
        staged = await ops.propose(ctx.op, {
          source: 'agent',
          ...prepared.input,
          request,
          assumptions,
        });
      } catch (error) {
        const findings = findingsOfRefusal(error);
        if (findings === null) throw error;
        return refusal(viewport, findings, prepared.autofixed);
      }
      if (staged.unchanged) {
        const data: LayoutStageData = { ...notStaged(viewport), unchanged: true, autofixed: [...prepared.autofixed] };
        return { data, text: ['the applied layout already is that: there is nothing to apply'] };
      }

      const { proposal, existing } = staged;
      const instance = await ops.instance(ctx.op);
      const url = previewUrlOf(instance.running ? instance.url : null, proposal.id);
      const wireframe = proposal.doc === null ? null : wireframeOf(proposal.doc, viewport);
      const view = proposalViewOf(proposal);
      const next = waitCommandOf(proposal.id);
      const text = [
        ...renderProposal({
          view,
          doc: proposal.doc,
          findings: proposal.findings,
          viewport,
          wireframe,
          nowMs: ctx.op.clock.now(),
        }),
        ...renderAutofixed(prepared.autofixed),
        previewLine(url),
      ];
      const warnings = [
        ...staticWarnings(state, request),
        ...(existing ? ['the same change already waits; no second proposal was made'] : []),
      ];

      let wait: LayoutWaitData | null = null;
      let exitCode: 0 | 1 | 4 = 0;
      // the proposal is staged all the same, so a wait that cannot run or fails keeps the result, and its id is printed
      if (waitSeconds !== null && instance.running) {
        const timing = { clock: ctx.op.clock, sleep: deps.sleep ?? sleepFor };
        try {
          const decision = await waitForDecision(ops, ctx.op, proposal.id, waitSeconds * 1_000, timing);
          wait = waitDataOf(decision);
          exitCode = waitExitCodeOf(decision.status);
        } catch (error) {
          if (!(error instanceof McsError)) throw error;
          const hint = error.hint === undefined ? '' : ` (${error.hint})`;
          warnings.push(`stopped waiting: ${error.message}${hint}`);
          exitCode = 1;
        }
      } else if (waitSeconds !== null) {
        warnings.push('not waiting: the app is not running, so nobody can apply or reject the proposal');
        exitCode = 1;
      }
      if (wait === null) text.push(`next:    ${next}   (the person applies or rejects it in the browser)`);
      else text.push(...renderWait(wait));
      const data: LayoutStageData = {
        staged: true,
        unchanged: false,
        proposal: view,
        findings: [...proposal.findings],
        autofixed: [...prepared.autofixed],
        viewport,
        wireframe,
        preview: { url },
        next: wait === null || wait.status === 'waiting' ? next : null,
        wait,
      };
      return { data, text, warnings, exitCode };
    },
  };
}

export const command: CommandDefinition = makeProposeCommand();
