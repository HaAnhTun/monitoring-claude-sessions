// `layout propose --fix` (ADR 0129): a finding carries a fix only when exactly one repair is certain, so it is applied to the
// candidate, never to a file or to what is live, and the candidate is judged again. Every finding whose fix was applied is
// returned, so no repair is hidden. Without `enabled` the value is judged once.
import { FINDINGS_MAX, applyFix, type Finding } from '@mcs/shared/layout';

export interface Judged<T> {
  readonly findings: readonly Finding[];
  /** What the value stands for; `null` while it cannot be read as that. */
  readonly result: T | null;
}

export interface Autofixed<T> extends Judged<T> {
  readonly autofixed: readonly Finding[];
}

export function autofix<T>(value: unknown, judge: (value: unknown) => Judged<T>, enabled: boolean): Autofixed<T> {
  const autofixed: Finding[] = [];
  let current = value;
  let judged = judge(current);
  // one fix for each round: it changes what the next judgement sees. The bound is the number of findings of one answer.
  while (enabled && autofixed.length < FINDINGS_MAX) {
    let next: { finding: Finding; value: unknown } | undefined;
    for (const finding of judged.findings) {
      if (finding.fix === undefined) continue;
      const applied = applyFix(current, finding.fix);
      if (applied.ok) {
        next = { finding, value: applied.value };
        break;
      }
    }
    if (next === undefined) break;
    autofixed.push(next.finding);
    current = next.value;
    judged = judge(current);
  }
  return { ...judged, autofixed };
}
