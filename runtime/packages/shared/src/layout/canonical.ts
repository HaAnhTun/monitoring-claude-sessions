// The canonical form of a layout (ADR 0120): the hash input and the file, both with sorted keys. The engine computes the
// hash itself; `shared` has no `node:crypto`.
import type { LayoutDocument } from './document.ts';
import { isPlainObject } from './json.ts';
import { mapTree, roundWeight } from './tree.ts';

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => stripUndefined(item));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, inner]) => inner !== undefined)
      .map(([key, inner]) => [key, stripUndefined(inner)]),
  );
}

function withoutUndefined<T>(value: T): T;
function withoutUndefined(value: unknown): unknown {
  return stripUndefined(value);
}

/**
 * A copy with `undefined` dropped and weights rounded to three decimals. Array order and `x-` notes are kept; the defaults
 * are already in place, because a parsed document holds them.
 */
export function normalizeLayout(doc: LayoutDocument): LayoutDocument {
  const copy = withoutUndefined(doc);
  return {
    ...copy,
    root: mapTree(copy.root, (node) =>
      node.type !== 'split'
        ? node
        : {
            ...node,
            children: node.children.map((child) =>
              'weight' in child.size ? { ...child, size: { weight: roundWeight(child.size.weight) } } : child,
            ),
          },
    ),
  };
}

/**
 * JSON with the keys of every object sorted by UTF-16 code unit. Written out because `JSON.stringify` puts integer-like
 * keys first, in numeric order.
 */
function sortedJson(value: unknown, indent: string, margin: string): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  const inner = margin + indent;
  const array = Array.isArray(value);
  const items = array
    ? value.map((item: unknown) => sortedJson(item, indent, inner))
    : Object.keys(value)
        // the default order of `sort` is by UTF-16 code unit
        .sort()
        .map((key) => {
          const colon = indent === '' ? ':' : ': ';
          return `${JSON.stringify(key)}${colon}${sortedJson(Reflect.get(value, key), indent, inner)}`;
        });
  const [open, close] = array ? ['[', ']'] : ['{', '}'];
  if (items.length === 0 || indent === '') return `${open}${items.join(',')}${close}`;
  return `${open}\n${inner}${items.join(`,\n${inner}`)}\n${margin}${close}`;
}

/** The compact text whose UTF-8 bytes are hashed. */
export function layoutHashInput(doc: LayoutDocument): string {
  return sortedJson(normalizeLayout(doc), '', '');
}

/** The file: two spaces, LF, no BOM, one final newline. */
export function formatLayout(doc: LayoutDocument): string {
  return `${sortedJson(normalizeLayout(doc), '  ', '')}\n`;
}
