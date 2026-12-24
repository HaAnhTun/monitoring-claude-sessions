// JSON values and the object shape that accepts `x-` notes.
import { z } from 'zod';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z
  .lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(JsonValueSchema),
      z.record(z.string(), JsonValueSchema),
    ]),
  )
  .meta({ id: 'JsonValue' });

export function cloneJson<T>(value: T): T;
export function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => cloneJson(item));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, cloneJson(inner)]));
}

/** UTF-8 length without `TextEncoder`, which `shared` does not have. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const NOTE_KEY_PREFIX = 'x-';

/**
 * A strict object that also keeps keys starting with `x-`: agents may leave notes. A note must be a JSON value, or the file
 * would not keep it (`JSON.parse` reads `1e999` as `Infinity`, which is written back as `null`). The unknown keys are
 * reported even when another field is wrong. The `x-caw-notes` marker reaches the JSON Schema, where the generator turns
 * it into `patternProperties`.
 */
export function withNotes<S extends z.ZodRawShape>(
  shape: S,
  id: string,
  check?: (value: Record<string, unknown>, ctx: z.RefinementCtx) => void,
) {
  return z
    .looseObject(shape)
    .superRefine(
      (value: unknown, ctx) => {
        if (!isPlainObject(value)) return;
        const keys = Object.keys(value).filter((key) => !Object.hasOwn(shape, key) && !key.startsWith(NOTE_KEY_PREFIX));
        if (keys.length > 0) ctx.addIssue({ code: 'unrecognized_keys', keys, input: value });
        for (const [key, note] of Object.entries(value)) {
          if (!key.startsWith(NOTE_KEY_PREFIX) || JsonValueSchema.safeParse(note).success) continue;
          ctx.addIssue({ code: 'custom', path: [key], message: 'the note is not a JSON value' });
        }
        check?.(value, ctx);
      },
      { when: () => true },
    )
    .meta({ id, 'x-caw-notes': true });
}
