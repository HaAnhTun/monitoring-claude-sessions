// An ASCII picture of a layout (ADR 0120), for the CLI and the proposal bar. Integer arithmetic only, so every platform draws
// the same bytes. Pixels are shared out as the host would, then each edge is mapped to a character cell, so two neighbours
// draw the line between them once. The picture never has a line wider than the grid, whatever the titles say.
import type { LayoutDocument, LayoutNode, PanelInstance, SplitChild } from './document.ts';
import { placedIds, roundWeight } from './tree.ts';

export interface WireframeViewport {
  readonly w: number;
  readonly h: number;
}

export interface WireframeOptions {
  /** The window that is drawn, in CSS pixels. 1440x900 by default. */
  readonly viewport?: WireframeViewport | undefined;
  /** The size of the grid; by default the one of the viewport. */
  readonly cols?: number | undefined;
  readonly rows?: number | undefined;
  /** What a panel is called; by default its title, else its id. */
  readonly titleOf?: ((id: string, panel: PanelInstance | undefined) => string | undefined) | undefined;
}

const DEFAULT_VIEWPORT: WireframeViewport = { w: 1_440, h: 900 };
const DEFAULT_GRID = { cols: 72, rows: 18 };
/** The grids that are not simply the default one scaled. */
const PRESETS: Readonly<Record<string, { cols: number; rows: number }>> = {
  '1440x900': DEFAULT_GRID,
  '1024x768': { cols: 52, rows: 14 },
};

const COLS_RANGE = [16, 160] as const;
const ROWS_RANGE = [5, 60] as const;
const VIEWPORT_MAX = 100_000;
const WEIGHT_UNITS = 1_000;

const clamp = (value: number, [low, high]: readonly [number, number]): number =>
  Number.isFinite(value) ? Math.min(high, Math.max(low, Math.floor(value))) : low;

/** An interval of one axis: pixels and the two cells that hold its border lines. */
interface Span {
  readonly px: number;
  readonly length: number;
  readonly from: number;
  readonly to: number;
}

/**
 * The pixel lengths of the children of a split: a fixed size keeps its pixels (at least its `min`), the rest is shared by
 * weight, a child under its `min` is held at it, and the whole is scaled to fill the split.
 */
function lengthsOf(children: readonly SplitChild[], length: number): number[] {
  const min = children.map((child) => child.min?.px ?? 0);
  const units = children.map(({ size }) =>
    'weight' in size ? Math.round(roundWeight(size.weight) * WEIGHT_UNITS) : 0,
  );
  const fixed = children.map(({ size }, i) => ('px' in size ? Math.max(size.px, min[i] ?? 0) : null));
  for (;;) {
    const rest = Math.max(0, length - fixed.reduce<number>((sum, px) => sum + (px ?? 0), 0));
    const total = fixed.reduce<number>((sum, px, i) => sum + (px === null ? (units[i] ?? 0) : 0), 0);
    const shares = fixed.map((px, i) => px ?? Math.floor((rest * (units[i] ?? 0)) / total));
    const short = shares.flatMap((share, i) => (fixed[i] === null && share < (min[i] ?? 0) ? [i] : []));
    if (short.length === 0) return shares;
    for (const i of short) fixed[i] = min[i] ?? 0;
  }
}

/** The spans of the children, or `null` when the cells cannot hold one box for each. */
function spansOf(children: readonly SplitChild[], span: Span, cellOf: (px: number) => number): Span[] | null {
  const count = children.length;
  // two cells for each: a border and one character of the inside
  if (span.to - span.from < 2 * count) return null;
  const lengths = lengthsOf(children, span.length);
  const total = lengths.reduce((sum, px) => sum + px, 0);
  let sum = 0;
  let px = span.px;
  let from = span.from;
  return lengths.map((length, i) => {
    sum += length;
    const last = i === count - 1;
    const end =
      span.px + (total === 0 ? Math.floor((span.length * (i + 1)) / count) : Math.floor((sum * span.length) / total));
    const to = last ? span.to : Math.min(Math.max(cellOf(end), from + 2), span.to - 2 * (count - 1 - i));
    const child: Span = { px, length: end - px, from, to };
    px = end;
    from = to;
    return child;
  });
}

const HORIZONTAL = 1;
const VERTICAL = 2;
const GLYPHS = [' ', '-', '|', '+'];

interface Grid {
  readonly lines: number[][];
  readonly labels: { x: number; y: number; text: string }[];
}

function mark(grid: Grid, x: number, y: number, bit: number): void {
  const line = grid.lines[y];
  if (line !== undefined) line[x] = (line[x] ?? 0) | bit;
}

/** Cuts to `width`, with two dots where there is room for them. */
function fit(text: string, width: number): string {
  if (text.length <= width) return text;
  return width > 2 ? `${text.slice(0, width - 2)}..` : text.slice(0, width);
}

function box(grid: Grid, x: Span, y: Span, label: string): void {
  for (let col = x.from; col <= x.to; col += 1) {
    mark(grid, col, y.from, HORIZONTAL);
    mark(grid, col, y.to, HORIZONTAL);
  }
  for (let row = y.from; row <= y.to; row += 1) {
    mark(grid, x.from, row, VERTICAL);
    mark(grid, x.to, row, VERTICAL);
  }
  grid.labels.push({ x: x.from + 1, y: y.from + 1, text: fit(label, x.to - x.from - 1) });
}

/** Accents off, then every code point that is not printable ASCII becomes `?`. */
function ascii(text: string): string {
  return (
    text
      .normalize('NFD')
      .replace(/\p{Mn}/gu, '')
      // the one common letter that does not decompose
      .replaceAll(String.fromCodePoint(0x110), 'D')
      .replaceAll(String.fromCodePoint(0x111), 'd')
      .replace(/[^ -~]/gu, '?')
  );
}

function defaultTitle(panel: PanelInstance | undefined): string | undefined {
  const title = panel?.title;
  return typeof title === 'object' ? title.en : title;
}

interface Drawing {
  readonly grid: Grid;
  readonly name: (id: string) => string;
  readonly cellX: (px: number) => number;
  readonly cellY: (px: number) => number;
}

function draw(to: Drawing, node: LayoutNode, x: Span, y: Span): void {
  if (node.type === 'panel') {
    box(to.grid, x, y, to.name(node.id));
    return;
  }
  if (node.type === 'tabs') {
    const items = node.items.map((id) => `${to.name(id)}${id === node.active ? '*' : ''}`);
    box(to.grid, x, y, `[${items.join('|')}]`);
    return;
  }
  const row = node.dir === 'row';
  const spans = spansOf(node.children, row ? x : y, row ? to.cellX : to.cellY);
  if (spans === null) {
    // too many to tell apart at this size: one box that names them
    box(to.grid, x, y, placedIds(node).map(to.name).join('+'));
    return;
  }
  node.children.forEach((child, i) => {
    const span = spans[i];
    if (span !== undefined) draw(to, child.node, row ? span : x, row ? y : span);
  });
}

/** `parked: a, b`, wrapped to the width of the grid. */
function parkedLines(ids: readonly string[], cols: number): string[] {
  if (ids.length === 0) return [];
  const lines: string[] = [];
  let line = 'parked:';
  for (const [i, id] of ids.entries()) {
    const word = i === ids.length - 1 ? id : `${id},`;
    if (line.length + 1 + word.length > cols) {
      lines.push(line);
      line = ' ';
    }
    line = `${line} ${word}`;
  }
  lines.push(line);
  return lines.map((text) => text.slice(0, cols));
}

/** The lines of the picture, each at most `cols` characters of ASCII, without trailing spaces, with a final newline. */
export function renderWireframe(doc: LayoutDocument, options: WireframeOptions = {}): string {
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const w = clamp(viewport.w, [1, VIEWPORT_MAX]);
  const h = clamp(viewport.h, [1, VIEWPORT_MAX]);
  const preset = PRESETS[`${String(w)}x${String(h)}`];
  const cols = clamp(options.cols ?? preset?.cols ?? (w * DEFAULT_GRID.cols) / DEFAULT_VIEWPORT.w, COLS_RANGE);
  const rows = clamp(options.rows ?? preset?.rows ?? (h * DEFAULT_GRID.rows) / DEFAULT_VIEWPORT.h, ROWS_RANGE);

  const panelOf = (id: string): PanelInstance | undefined =>
    Object.hasOwn(doc.panels, id) ? doc.panels[id] : undefined;
  const titleOf = options.titleOf ?? ((_id: string, panel: PanelInstance | undefined) => defaultTitle(panel));
  const grid: Grid = { lines: Array.from({ length: rows }, () => Array<number>(cols).fill(0)), labels: [] };
  const drawing: Drawing = {
    grid,
    name: (id) => {
      const title = titleOf(id, panelOf(id)) ?? '';
      return ascii(title === '' ? id : title);
    },
    cellX: (px) => Math.floor((px * (cols - 1)) / w),
    cellY: (px) => Math.floor((px * (rows - 1)) / h),
  };
  draw(drawing, doc.root, { px: 0, length: w, from: 0, to: cols - 1 }, { px: 0, length: h, from: 0, to: rows - 1 });

  const cells = grid.lines.map((line) => line.map((bits) => GLYPHS[bits] ?? ' '));
  for (const { x, y, text } of grid.labels) cells[y]?.splice(x, text.length, ...Array.from(text));

  const placed = new Set(placedIds(doc.root));
  const parked = Object.keys(doc.panels)
    .filter((id) => !placed.has(id))
    .sort();
  const lines = [...cells.map((line) => line.join('')), ...parkedLines(parked, cols)];
  return `${lines.map((line) => line.trimEnd()).join('\n')}\n`;
}
