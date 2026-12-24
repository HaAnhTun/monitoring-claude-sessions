// Seeded layouts and operations for the property tests of the layout system, shared by the shared, engine, server and web
// suites (subpath `@mcs/testkit/layout-fuzz`). No Node built-in, so a browser test can import it. Every run is a function of
// its seed. A share of the operations is meant to be refused.
import {
  BOOTSTRAP_PANEL_FACTS,
  CONFIG_MAX_BYTES,
  DEFAULT_LAYOUT,
  applyOps,
  createStaticCatalogue,
  layoutHashInput,
  normalizeLayout,
  type ApplyOpsResult,
  type LayoutDocument,
  type LayoutOp,
  type LayoutSide,
  type LayoutSize,
  type PanelCatalogue,
} from '@mcs/shared/layout';

/** The public-domain mulberry32 algorithm: a function returning the next float in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface FuzzRng {
  next(): number;
  /** Integer in [0, maxExclusive). */
  int(maxExclusive: number): number;
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
}

export function createFuzzRng(seed: number): FuzzRng {
  const next = mulberry32(seed);
  const int = (maxExclusive: number): number => {
    if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
      throw new RangeError(`int() needs a positive integer bound, got ${String(maxExclusive)}`);
    }
    return Math.floor(next() * maxExclusive);
  };
  return {
    next,
    int,
    chance: (probability) => next() < probability,
    pick: <T>(items: readonly T[]): T => {
      const item = items.length === 0 ? undefined : items[int(items.length)];
      if (item === undefined) throw new RangeError('pick() of an empty list');
      return item;
    },
  };
}

export const FUZZ_CATALOGUE: PanelCatalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);

/** The built-in default layout under an id of its own. */
export const FUZZ_BASE_LAYOUT: LayoutDocument = normalizeLayout({ ...DEFAULT_LAYOUT, id: 'fuzz' });

// some types are not in the catalogue: the operations are structural and leave them to the validator
const TYPES = ['caw.terminal', 'caw.terminal', 'caw.health', 'caw.monitor', 'caw.tokens.usage', 'caw.projects'];
const SIDES: readonly LayoutSide[] = ['left', 'right', 'top', 'bottom'];

/** How a run leans: most seeds mix every op, some only add (to reach the limits), some mostly take panels away. */
type Mood = 'mixed' | 'grow' | 'shrink';

const KINDS: Readonly<Record<Mood, readonly LayoutOp['op'][]>> = {
  mixed: ['add', 'add', 'add', 'remove', 'move', 'move', 'resize', 'resize', 'hide', 'show', 'show', 'set', 'set'],
  grow: [...Array.from({ length: 30 }, () => 'add' as const), 'move', 'hide', 'show'],
  shrink: ['remove', 'remove', 'hide', 'hide', 'hide', 'show', 'add', 'move'],
};

function moodOf(seed: number): Mood {
  if (seed % 5 === 3) return 'grow';
  return seed % 5 === 4 ? 'shrink' : 'mixed';
}

/** An id of the layout, mostly; sometimes one a letter off or one that is not there. */
function someId(rng: FuzzRng, doc: LayoutDocument): string {
  const id = rng.pick(Object.keys(doc.panels));
  const roll = rng.next();
  if (roll < 0.04) return `${id.slice(0, 30)}z`;
  return roll < 0.07 ? 'ghost' : id;
}

interface Place {
  beside?: string;
  side?: LayoutSide;
  into?: string;
}

function somePlace(rng: FuzzRng, doc: LayoutDocument): Place {
  const roll = rng.next();
  if (roll < 0.25) return { into: someId(rng, doc) };
  if (roll < 0.7) return { beside: someId(rng, doc), side: rng.pick(SIDES) };
  if (roll < 0.94) return { side: rng.pick(SIDES) };
  // the three wrong forms
  if (roll < 0.96) return { beside: someId(rng, doc) };
  return roll < 0.98 ? { into: someId(rng, doc), side: rng.pick(SIDES) } : {};
}

function someSize(rng: FuzzRng): LayoutSize {
  const roll = rng.next();
  if (roll < 0.04) return { weight: 0 };
  if (roll < 0.08) return { px: 10 };
  if (roll < 0.7) return { weight: rng.int(10_000) / 1_000 + 0.000_3 };
  return { px: 40 + rng.int(600) };
}

function someOp(rng: FuzzRng, doc: LayoutDocument, mood: Mood): LayoutOp {
  const kind = rng.pick(KINDS[mood]);
  if (kind === 'add') {
    const id = rng.chance(0.15) ? { id: rng.chance(0.5) ? someId(rng, doc) : `p${String(rng.int(30))}` } : {};
    return {
      op: 'add',
      // the one single-instance type would only slow a growing run down
      use: rng.pick(mood === 'grow' ? TYPES.slice(0, -1) : TYPES),
      ...id,
      ...somePlace(rng, doc),
      ...(rng.chance(0.3) ? { size: someSize(rng) } : {}),
    };
  }
  const panel = someId(rng, doc);
  switch (kind) {
    case 'remove':
    case 'hide':
      return { op: kind, panel };
    case 'move':
      return { op: kind, panel, ...somePlace(rng, doc) };
    case 'show': {
      // mostly a parked panel, so that `show` has something to do
      const placed = new Set<string>();
      JSON.stringify(doc.root, (key, value: unknown) => {
        if (key !== 'type' && typeof value === 'string') placed.add(value);
        return value;
      });
      const parked = Object.keys(doc.panels).filter((id) => !placed.has(id));
      const target = parked.length > 0 && rng.chance(0.8) ? rng.pick(parked) : panel;
      return { op: kind, panel: target, ...(rng.chance(0.5) ? somePlace(rng, doc) : {}) };
    }
    case 'resize':
      return {
        op: kind,
        panel,
        size: someSize(rng),
        ...(rng.chance(0.3) ? { up: rng.int(4) } : {}),
        ...(rng.chance(0.2) ? { min: { px: 40 + rng.int(300) } } : {}),
      };
    case 'set': {
      // half of a config limit: two of these keys on one panel are too much
      const big = 'a'.repeat(CONFIG_MAX_BYTES / 2);
      const config = rng.pick([
        { limit: rng.int(100) },
        { range: null },
        { bind: 'slot', slot: rng.pick(['a', 'b']) },
        { one: big },
        { two: big },
      ]);
      return {
        op: kind,
        panel,
        config,
        ...(rng.chance(0.3) ? { title: rng.chance(0.3) ? null : `Panel ${String(rng.int(9))}` } : {}),
      };
    }
  }
}

export interface FuzzStep {
  readonly index: number;
  /** The document the batch met. */
  readonly before: LayoutDocument;
  /** `layoutHashInput(before)`, taken before the batch ran. */
  readonly input: string;
  readonly ops: readonly LayoutOp[];
  readonly result: ApplyOpsResult;
}

/** `count` operations in batches of one to three, each batch applied to what the last accepted one gave. */
export function* fuzzLayout(seed: number, count: number): Generator<FuzzStep> {
  const rng = createFuzzRng(seed);
  const mood = moodOf(seed);
  let doc = FUZZ_BASE_LAYOUT;
  for (let done = 0, index = 0; done < count; index += 1) {
    const size = Math.min(count - done, rng.chance(0.85) ? 1 : 2 + rng.int(2));
    const before = doc;
    const ops = Array.from({ length: size }, () => someOp(rng, before, mood));
    const input = layoutHashInput(before);
    const result = applyOps(before, ops, FUZZ_CATALOGUE);
    yield { index, before, input, ops, result };
    done += size;
    if (result.ok) doc = result.doc;
  }
}

/** A sound layout reached from the base by random operations. */
export function randomLayout(seed: number, count = 20): LayoutDocument {
  let doc = FUZZ_BASE_LAYOUT;
  for (const { result } of fuzzLayout(seed, count)) if (result.ok) doc = result.doc;
  return doc;
}
