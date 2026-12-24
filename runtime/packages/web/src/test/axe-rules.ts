// What the two accessibility runs share (CAW-172, ADR 0077 decision 2): the rule sets, the exclusion list and the report. The
// component run (`src/a11y.test.tsx`, happy-dom) and the browser run (`e2e/specs/a11y.spec.ts` through `e2e/support/axe.ts`) read
// this file, so that they cannot drift apart. It imports nothing, because Playwright loads it in Node too.
//
// A report holds the rule, the impact, the number of elements and at most three selectors: never page text.

/** The rules of WCAG 2.0 A and AA, 2.1 AA and 2.2 AA, by the tags axe gives them. */
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] as const;

/** One accepted violation: the rule, the elements (a CSS selector they match) and why it is accepted. */
export interface AxeExclusion {
  readonly rule: string;
  readonly selector: string;
  readonly reason: string;
}

/** Empty, and meant to stay empty: a finding is fixed in the interface, not listed here. */
export const AXE_EXCLUSIONS: readonly AxeExclusion[] = [];

/** The part of a violation of `axe.run` that the report reads. */
export interface RawViolation {
  readonly id: string;
  readonly impact?: string | null | undefined;
  readonly helpUrl: string;
  /** `target`: the selector of the element, one more per frame or shadow root above it (innermost last). */
  readonly nodes: readonly { readonly target: readonly (string | readonly string[])[] }[];
}

export interface AxeViolation {
  readonly id: string;
  readonly impact: string;
  readonly count: number;
  /** At most `MAX_SELECTORS`, without the values of attributes. */
  readonly selectors: readonly string[];
  readonly helpUrl: string;
}

export interface SummarizeOptions {
  /** Whether the element a selector of axe names matches the selector of an exclusion. */
  readonly matches: (target: string, selector: string) => boolean | Promise<boolean>;
  /** Default `AXE_EXCLUSIONS`. */
  readonly exclusions?: readonly AxeExclusion[];
}

const MAX_SELECTORS = 3;

/** An attribute selector: its name, then an operator and a quoted or bare value. */
const ATTRIBUTE_VALUE = /\[\s*([^\s~|^$*=\]"']+)\s*[~|^$*]?=\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\]]*)[^\]]*\]/g;

/**
 * axe names an element by its attributes when it has no better way, and a `title` or an `aria-label` holds text of the page: the
 * values go, the attribute names stay.
 */
export function scrubSelector(selector: string): string {
  return selector.replace(ATTRIBUTE_VALUE, '[$1]');
}

/** The violations as the report shows them, without the elements an exclusion of their rule names. */
export async function summarizeViolations(
  violations: readonly RawViolation[],
  { matches, exclusions = AXE_EXCLUSIONS }: SummarizeOptions,
): Promise<AxeViolation[]> {
  const report: AxeViolation[] = [];
  for (const violation of violations) {
    const accepted = exclusions.filter((exclusion) => exclusion.rule === violation.id);
    const targets: string[] = [];
    for (const node of violation.nodes) {
      const target = node.target.flat().at(-1) ?? '';
      let excluded = false;
      for (const exclusion of accepted) excluded ||= await matches(target, exclusion.selector);
      if (!excluded) targets.push(target);
    }
    if (targets.length === 0) continue;
    report.push({
      id: violation.id,
      impact: violation.impact ?? 'unknown',
      count: targets.length,
      selectors: targets.slice(0, MAX_SELECTORS).map(scrubSelector),
      helpUrl: violation.helpUrl,
    });
  }
  return report;
}
