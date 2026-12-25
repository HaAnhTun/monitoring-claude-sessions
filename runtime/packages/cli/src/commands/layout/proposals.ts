// `layout proposals [PID]` (ADR 0129): what waits for the person, or what one proposal looks like, whatever became of it.
// Reads only; the text of a proposal was written by an agent and is printed as data.
import { McsError } from '@mcs/shared';
import { LAYOUT_VIEWPORTS, type LayoutProposalsData, type ProposalView } from '@mcs/shared/customize';
import { ProposalIdSchema } from '@mcs/shared/layout';

import { noProposal } from '../../layout/approval-wait.ts';
import type { LayoutOps } from '../../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../../layout/real-ops.ts';
import {
  ageText,
  oneLine,
  previewLine,
  previewUrlOf,
  proposalViewOf,
  renderProposal,
  wireframeOf,
} from '../../layout/render.ts';
import type { CommandContext, CommandDefinition, CommandResult } from '../../main.ts';

const REQUEST_SHOWN = 80;
const STATUSES = ['pending', 'all'] as const;

const row = (view: ProposalView, nowMs: number): string =>
  `${view.id}  ${view.status.padEnd(8)} ${view.source.padEnd(6)} ${ageText(view, nowMs).padEnd(10)} ${oneLine(view.layout)}  ${oneLine(view.request, REQUEST_SHOWN)}`.trimEnd();

async function detailOf(ops: LayoutOps, ctx: CommandContext, id: string): Promise<CommandResult> {
  if (!ProposalIdSchema.safeParse(id).success) {
    throw new McsError('USAGE', 'PID is a proposal id such as p-0a1b2c3d');
  }
  const proposal = await ops.proposal(ctx.op, id);
  if (proposal === null) throw noProposal(id);
  const instance = await ops.instance(ctx.op);
  const viewport = LAYOUT_VIEWPORTS[0];
  const url = previewUrlOf(instance.running ? instance.url : null, id);
  const wireframe = proposal.doc === null ? null : wireframeOf(proposal.doc, viewport);
  const view = proposalViewOf(proposal);
  const data: LayoutProposalsData = {
    proposals: [view],
    detail: { findings: [...proposal.findings], viewport, wireframe, preview: { url } },
  };
  const block = renderProposal({
    view,
    doc: proposal.doc,
    findings: proposal.findings,
    viewport,
    wireframe,
    nowMs: ctx.op.clock.now(),
  });
  return { data, text: [...block, previewLine(url)] };
}

export function makeProposalsCommand(ops: LayoutOps = REAL_LAYOUT_OPS): CommandDefinition {
  return {
    name: 'layout proposals',
    summary: 'the proposals that wait for the person, or one of them with its picture',
    synopsis: '[PID] [--status pending|all]',
    options: {
      status: {
        type: 'string',
        valueName: 'STATUS',
        choices: STATUSES,
        description: 'which proposals to list (default pending)',
      },
    },
    positionals: { max: 1 },
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const [id] = ctx.args.positionals;
      if (id !== undefined) return detailOf(ops, ctx, id);
      const all = ctx.args.string('status') === 'all';
      const found = (await ops.proposals(ctx.op)).filter((proposal) => all || proposal.status === 'pending');
      const views = found.map(proposalViewOf);
      const nowMs = ctx.op.clock.now();
      const data: LayoutProposalsData = { proposals: views, detail: null };
      const none = all ? 'there is no proposal' : 'no proposal waits for the person';
      return { data, text: views.length === 0 ? [none] : views.map((view) => row(view, nowMs)) };
    },
  };
}

export const command: CommandDefinition = makeProposalsCommand();
