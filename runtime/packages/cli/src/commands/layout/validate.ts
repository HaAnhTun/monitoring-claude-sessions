// `layout validate FILE|ID` (ADR 0129): the findings of a layout file or of a layout by id. Offline, and it writes nothing: a
// broken document is a finding, a missing one is `LAYOUT_NOT_FOUND`. Exit 1 when there is an error.
import { McsError } from '@mcs/shared';
import type { LayoutValidateData } from '@mcs/shared/customize';
import {
  LAYOUT_MAX_BYTES,
  makeFinding,
  parseLayoutText,
  validateLayout,
  type Finding,
  type LayoutDocument,
} from '@mcs/shared/layout';

import { layoutRefOf, readInputText, type LayoutRef } from '../../layout/input.ts';
import { countFindings, panelStates, renderFindings, renderPanelStates } from '../../layout/render.ts';
import { PANEL_TYPES, type LayoutOps } from '../../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../../layout/real-ops.ts';
import type { CommandContext, CommandDefinition, CommandResult } from '../../main.ts';

interface Judged {
  readonly source: LayoutValidateData['source'];
  readonly document: LayoutDocument | null;
  readonly findings: readonly Finding[];
}

function judged(source: LayoutValidateData['source'], document: LayoutDocument): Judged {
  return { source, document, findings: validateLayout(document, PANEL_TYPES) };
}

const unread = (source: LayoutValidateData['source'], findings: readonly Finding[]): Judged => ({
  source,
  document: null,
  findings,
});

const missing = (what: string, hint?: string): McsError =>
  new McsError('LAYOUT_NOT_FOUND', what, hint === undefined ? {} : { hint });

async function judgeFile(file: string): Promise<Judged> {
  const source = { kind: 'file', id: null } as const;
  const read = await readInputText(file, LAYOUT_MAX_BYTES);
  if (read.kind === 'absent') throw missing('the file is not there');
  if (read.kind === 'not_file') throw missing('that is not a file');
  if (read.kind === 'too_large') return unread(source, [makeFinding('layout_too_large', '')]);
  if (read.kind !== 'ok') return unread(source, [makeFinding('layout_syntax', '')]);
  const parsed = parseLayoutText(read.text);
  return parsed.ok ? judged(source, parsed.doc) : unread(source, parsed.findings);
}

async function judge(ops: Pick<LayoutOps, 'read' | 'state'>, ctx: CommandContext, ref: LayoutRef): Promise<Judged> {
  if (ref.kind === 'file') return judgeFile(ref.path);
  const found = await ops.read(ctx.op, ref.id);
  if (found.kind === 'absent') {
    const ids = (await ops.state(ctx.op)).layouts.map((layout) => layout.id).join(', ');
    throw missing(`no layout '${ref.id}'`, `the layouts are ${ids}`);
  }
  if (found.kind === 'invalid') return unread({ kind: 'user', id: ref.id }, found.findings);
  return judged({ kind: found.origin === 'file' ? 'user' : 'builtin', id: ref.id }, found.document);
}

export function makeValidateCommand(
  ops: Pick<LayoutOps, 'read' | 'state' | 'instance'> = REAL_LAYOUT_OPS,
): CommandDefinition {
  return {
    name: 'layout validate',
    summary: 'the findings of a layout file or of a layout by id; writes nothing',
    synopsis: 'FILE|ID [--resolved]',
    options: {
      resolved: { type: 'boolean', description: 'say for each panel whether it can run here and its slot is bound' },
    },
    positionals: { max: 1 },
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const [asked] = ctx.args.positionals;
      if (asked === undefined) {
        throw new McsError('USAGE', 'layout validate needs a FILE or an ID', { hint: 'a file of that shape: ./name' });
      }
      const ref = layoutRefOf(asked);
      const { source, document, findings } = await judge(ops, ctx, ref);
      let panels: LayoutValidateData['panels'] = null;
      if (ctx.args.flag('resolved') && document !== null) {
        const instance = await ops.instance(ctx.op);
        panels = panelStates(document, PANEL_TYPES, instance.running ? instance.boundSlots : []);
      }
      const counts = countFindings(findings);
      const data: LayoutValidateData = {
        source,
        valid: counts.error === 0,
        counts,
        findings: [...findings],
        panels,
      };
      const label = `layout ${source.id ?? 'file'}`;
      const text = [...renderFindings(label, findings), ...(panels === null ? [] : renderPanelStates(panels))];
      return { data, text, exitCode: data.valid ? 0 : 1 };
    },
  };
}

export const command: CommandDefinition = makeValidateCommand();
