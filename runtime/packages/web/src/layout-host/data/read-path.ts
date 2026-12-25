// A dotted field path over the answer of a route: own properties of plain objects only, so a config never reaches a
// prototype, the length of an array or anything else the server did not send.

const REFUSED = new Set(['__proto__', 'constructor', 'prototype']);

export function readPath(value: unknown, path: string): unknown {
  let at = value;
  for (const part of path.split('.')) {
    if (REFUSED.has(part) || typeof at !== 'object' || at === null || Array.isArray(at)) return undefined;
    if (!Object.hasOwn(at, part)) return undefined;
    at = Reflect.get(at, part);
  }
  return at;
}
