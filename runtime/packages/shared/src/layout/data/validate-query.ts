// The query of a data panel (ADR 0131): each key against the allow-list of its source, each value against its rule, and the
// whole through the schema of the route, as `dataQuerySchema` reads it. A finding names the key and the rule, never the value.
import { makeFinding, safePointer, type Finding } from '../findings.ts';
import type { JsonValue } from '../json.ts';
import { dataQuerySchema } from './config.ts';
import { keyRepairs, replaceFix, shortToken, suggest, type Segments } from './fixes.ts';
import { EXCLUDED_QUERY_KEYS, type DataSourceId, type QueryRule } from './source-types.ts';
import { DATA_SOURCES } from './sources/index.ts';

type ExcludedKey = (typeof EXCLUDED_QUERY_KEYS)[number];

/** Why no source takes the key. */
const EXCLUDED_REASONS: Readonly<Record<ExcludedKey, string>> = {
  session: 'identity',
  project: 'identity',
  workItem: 'identity',
  agent: 'identity',
  cursor: 'paging',
  afterId: 'paging',
  around: 'paging',
  includeTotal: 'paging',
  includeUnmatched: 'paging',
  window: 'absolute_time',
  from: 'absolute_time',
  to: 'absolute_time',
};

/** Said beside the refusal of a project or a session: the word `identity` alone does not tell what to do instead. */
const NO_IDENTITY = ': a layout names no project or session';

const reasonOf = (key: string): string | undefined => {
  const excluded = EXCLUDED_QUERY_KEYS.find((name) => name === key);
  return excluded === undefined ? undefined : EXCLUDED_REASONS[excluded];
};

/** The rule in the words of a hint. */
function ruleHint(rule: QueryRule): Record<string, JsonValue> {
  switch (rule.type) {
    case 'enum':
      return { rule: rule.type, allowed: [...rule.values] };
    case 'list':
      return { rule: rule.type, allowed: [...rule.values], max: rule.max };
    case 'int':
    case 'text':
      return { rule: rule.type, min: rule.min, max: rule.max };
    case 'flag':
      return { rule: rule.type };
    case 'ids':
      return { rule: rule.type, max: rule.max, maxLength: rule.maxLength };
  }
}

/** The value a mistyped one certainly means: a number or a boolean written as text. */
function retyped(rule: QueryRule, value: unknown): number | boolean | undefined {
  if (typeof value !== 'string') return undefined;
  if (rule.type === 'int') return /^-?\d{1,15}$/.test(value) ? Number(value) : undefined;
  if (rule.type !== 'flag') return undefined;
  return value === 'true' || value === '1' ? true : value === 'false' ? false : undefined;
}

/** A value of `enum` or `list` that is not one of the values, with the near name when there is one. */
function choiceFinding(key: string, rule: QueryRule, value: string, at: Segments): Finding {
  const values = rule.type === 'enum' || rule.type === 'list' ? rule.values : [];
  const { near, only } = suggest(value, values);
  return makeFinding('query_invalid', safePointer(at), {
    message: `a value of the query key "${key}" is not one of the allowed ones`,
    hint: { key, ...ruleHint(rule), ...(near.length === 0 ? {} : { didYouMean: near }) },
    fix: only === undefined ? undefined : replaceFix(at, only),
  });
}

/** What is wrong with one value that its rule, or the route, refuses. */
function valueFindings(key: string, rule: QueryRule, value: unknown, accepts: (given: unknown) => boolean): Finding[] {
  const at: Segments = ['query', key];
  if (rule.type === 'enum' || rule.type === 'list') {
    if (typeof value === 'string' && !rule.values.includes(value)) return [choiceFinding(key, rule, value, at)];
    if (rule.type === 'list' && Array.isArray(value) && value.length <= rule.max) {
      const items: readonly unknown[] = value;
      const bad = items.flatMap((item, index) =>
        typeof item === 'string' && !rule.values.includes(item) ? [choiceFinding(key, rule, item, [...at, index])] : [],
      );
      if (bad.length > 0) return bad;
    }
  }
  const meant = retyped(rule, value);
  return [
    makeFinding('query_invalid', safePointer(at), {
      message: `the value of the query key "${key}" breaks its rule`,
      hint: { key, ...ruleHint(rule) },
      fix: meant !== undefined && accepts(meant) ? replaceFix(at, meant) : undefined,
    }),
  ];
}

export function checkQuery(source: DataSourceId, query: Readonly<Record<string, unknown>>): Finding[] {
  const rules = DATA_SOURCES[source].query;
  const schema = dataQuerySchema(source);
  const accepts = (key: string, value: unknown): boolean => schema.safeParse({ [key]: value }).success;
  const ruleOf = (key: string): QueryRule | undefined => (Object.hasOwn(rules, key) ? rules[key] : undefined);

  const unknown = Object.keys(query).filter((key) => ruleOf(key) === undefined);
  // a key that no source takes is not a typo of another one
  const repairs = keyRepairs(
    query,
    ['query'],
    unknown.filter((key) => reasonOf(key) === undefined),
    Object.keys(rules),
    accepts,
  );
  const findings = unknown.map((key) => {
    const repair = repairs.find((entry) => entry.key === key);
    const near = repair?.near ?? [];
    return makeFinding('query_key_not_allowed', safePointer(['query', key]), {
      message: `the source ${source} takes no query key "${shortToken(key)}"${reasonOf(key) === 'identity' ? NO_IDENTITY : ''}`,
      hint: {
        reason: reasonOf(key) ?? 'not_listed',
        allowed: Object.keys(rules),
        ...(near.length === 0 ? {} : { didYouMean: near }),
      },
      fix: repair?.fix,
    });
  });

  const accepted: [string, unknown][] = [];
  for (const [key, value] of Object.entries(query)) {
    const rule = ruleOf(key);
    if (rule === undefined) continue;
    if (accepts(key, value)) accepted.push([key, value]);
    else findings.push(...valueFindings(key, rule, value, (given) => accepts(key, given)));
  }
  // what only the route can say: two values that contradict each other
  const together = schema.safeParse(Object.fromEntries(accepted));
  for (const issue of together.error?.issues ?? []) {
    const key = shortToken(String(issue.path[0] ?? ''));
    findings.push(
      makeFinding('query_invalid', safePointer(['query', ...issue.path]), {
        message: `the route refuses the value of the query key "${key}" beside the other ones`,
        hint: { key, rule: 'route' },
      }),
    );
  }
  return findings;
}
