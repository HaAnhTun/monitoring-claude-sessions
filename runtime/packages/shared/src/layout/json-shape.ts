// The pre-scan that runs before any schema (ADR 0120): `JSON.parse` accepts 100,000 levels, zod overflows the stack near
// 2,000, and a throw in the engine would end every terminal. The walk uses its own stack, never recursion.
import { makeFinding, safePointer, type Finding } from './findings.ts';
import { JSON_MAX_DEPTH, JSON_MAX_NODES } from './limits.ts';

interface Frame {
  readonly value: object;
  readonly depth: number;
  readonly parent: Frame | null;
  readonly key: string;
}

function pathOf(frame: Frame, last: string): string {
  const segments = [last];
  for (let at: Frame = frame; at.parent !== null; at = at.parent) segments.push(at.key);
  return safePointer(segments.reverse());
}

/**
 * Empty when the value may go to a schema. `json_too_deep` when it is nested too deeply or holds too many values (the walk
 * stops there, so a cyclic value ends too); `field_unknown` for a `__proto__` key, which a schema would drop silently.
 */
export function jsonShapeFindings(value: unknown): Finding[] {
  if (typeof value !== 'object' || value === null) return [];
  const findings: Finding[] = [];
  const stack: Frame[] = [{ value, depth: 1, parent: null, key: '' }];
  let nodes = 1;
  for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
    for (const key of Object.keys(frame.value)) {
      if (key === '__proto__') findings.push(makeFinding('field_unknown', pathOf(frame, key)));
      const inner: unknown = Reflect.get(frame.value, key);
      nodes += 1;
      if (nodes > JSON_MAX_NODES) {
        return [makeFinding('json_too_deep', '', { hint: { maxNodes: JSON_MAX_NODES } })];
      }
      if (typeof inner !== 'object' || inner === null) continue;
      if (frame.depth === JSON_MAX_DEPTH) {
        return [makeFinding('json_too_deep', '', { hint: { maxDepth: JSON_MAX_DEPTH } })];
      }
      stack.push({ value: inner, depth: frame.depth + 1, parent: frame, key });
    }
  }
  return findings;
}
