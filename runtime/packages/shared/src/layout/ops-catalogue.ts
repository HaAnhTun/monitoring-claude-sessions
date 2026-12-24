// What the CLI guide prints about each operation: data, so no text of it is copied by hand. Each example applies to a layout
// with a project list, a terminal, a token panel and a parked panel `health` (`shared/test/fixtures/layout/ops/`).
import type { LayoutOp, LayoutOpName } from './ops.ts';

export interface OpCatalogueEntry {
  readonly op: LayoutOpName;
  /** The keys besides `op`; a question mark marks an optional one. */
  readonly fields: readonly string[];
  readonly meaning: string;
  readonly example: LayoutOp;
}

export const OP_CATALOGUE: readonly OpCatalogueEntry[] = [
  {
    op: 'add',
    fields: ['use', 'id?', 'beside?', 'side?', 'into?', 'size?', 'config?', 'title?'],
    meaning:
      'A new panel of type "use". Place it with "into" (a tab of that panel\'s group), with "beside" and "side", or with ' +
      '"side" alone (the edge of the window). "size" is ignored with "into".',
    example: {
      op: 'add',
      use: 'caw.terminal',
      beside: 'terminal',
      side: 'bottom',
      config: { bind: 'slot', slot: 'a' },
    },
  },
  {
    op: 'remove',
    fields: ['panel'],
    meaning: 'Deletes the panel and its settings. The last placed panel stays.',
    example: { op: 'remove', panel: 'tokens' },
  },
  {
    op: 'move',
    fields: ['panel', 'beside?', 'side?', 'into?'],
    meaning: 'Places a panel elsewhere, with the same ways as "add". Its id and settings stay.',
    example: { op: 'move', panel: 'tokens', beside: 'terminal', side: 'right' },
  },
  {
    op: 'resize',
    fields: ['panel', 'size', 'min?', 'up?'],
    meaning:
      'Sets the size of the panel, or of its tab group: a weight relative to the siblings, or fixed px. "up":1 sizes the ' +
      'split that holds it instead. The siblings keep their numbers.',
    example: { op: 'resize', panel: 'tokens', size: { px: 240 } },
  },
  {
    op: 'hide',
    fields: ['panel'],
    meaning: 'Takes the panel out of the layout and keeps it with its settings. The last placed panel stays.',
    example: { op: 'hide', panel: 'tokens' },
  },
  {
    op: 'show',
    fields: ['panel', 'beside?', 'side?', 'into?', 'size?'],
    meaning: 'Places a hidden panel again; without a place, at the right edge of the window.',
    example: { op: 'show', panel: 'health' },
  },
  {
    op: 'set',
    fields: ['panel', 'config?', 'title?'],
    meaning: 'Changes settings key by key and the title. A value replaces the old one; null removes it.',
    example: { op: 'set', panel: 'tokens', config: { range: '7d' }, title: 'Tokens this week' },
  },
];
