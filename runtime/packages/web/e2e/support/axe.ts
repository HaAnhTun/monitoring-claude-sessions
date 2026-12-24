// The browser side of the accessibility run (CAW-172, ADR 0077 decision 2): axe in the real Chrome, with colour contrast computed.
// The script is read from the installed `axe-core` package, never from a URL, and runs through the debugging protocol
// (`page.evaluate`), so the content security policy of the app stays as it is (a script tag would need `bypassCSP`).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { Page } from '@playwright/test';

import { AXE_TAGS, summarizeViolations, type AxeViolation, type RawViolation } from '../../src/test/axe-rules.ts';

export interface RunAxeOptions {
  /** A CSS selector to scan; the whole document without it. */
  readonly include?: string;
  /** The language and the theme the page must be drawn in: a page in another one is an error, not a clean scan. */
  readonly locale: 'en' | 'vi';
  readonly theme: 'light' | 'dark';
}

let source: string | null = null;

function axeSource(): string {
  source ??= readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  return source;
}

/** What one run in the page answers: the violations, and how many elements the contrast rule judged. */
interface PageRun {
  readonly language: string;
  readonly theme: string | null;
  readonly contrastJudged: number;
  readonly violations: RawViolation[];
}

/**
 * The script of one run. axe does not model the top layer of the browser: under a modal dialog it still counts what lies behind, and
 * can then judge the contrast of no text of the dialog (`bgOverlap`, the stop dialog over a terminal). So a whole-document run with a
 * modal dialog open runs every other rule on the page as it is, and the contrast rule on the dialog alone, with the content around
 * it taken out of the layout for that moment. That content is inert then, so its contrast is not what a user reads.
 */
const RUN_IN_PAGE = `(async ({ include, tags }) => {
  const modal = include === null ? document.querySelector('dialog:modal') : null;
  const results = [
    await window.axe.run(include === null ? document : include, {
      runOnly: { type: 'tag', values: tags },
      ...(modal === null ? {} : { rules: { 'color-contrast': { enabled: false } } }),
    }),
  ];
  if (modal !== null) {
    const hidden = [];
    for (let node = modal; node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling === node) continue;
        hidden.push([sibling, sibling.style.display]);
        sibling.style.display = 'none';
      }
    }
    try {
      results.push(await window.axe.run(modal, { runOnly: { type: 'rule', values: ['color-contrast'] } }));
    } finally {
      for (const [element, display] of hidden) element.style.display = display;
    }
  }
  const violations = results.flatMap((result) => result.violations);
  const judged = [...results.flatMap((result) => result.passes), ...violations].filter((rule) => rule.id === 'color-contrast');
  return {
    language: document.documentElement.lang,
    theme: document.documentElement.getAttribute('data-theme'),
    contrastJudged: judged.reduce((sum, rule) => sum + rule.nodes.length, 0),
    violations: violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      helpUrl: violation.helpUrl,
      nodes: violation.nodes.map((node) => ({ target: node.target })),
    })),
  };
})`;

/**
 * Runs the rules of `AXE_TAGS` on the page as it is drawn now and returns its violations. It fails when the page is not in the
 * language and theme asked for, and when the contrast rule judged no element: both would pass without having looked.
 */
export async function runAxe(page: Page, options: RunAxeOptions): Promise<AxeViolation[]> {
  if (await page.evaluate<boolean>('typeof window.axe === "undefined"')) await page.evaluate(axeSource());
  const input = JSON.stringify({ include: options.include ?? null, tags: AXE_TAGS });
  const run = await page.evaluate<PageRun>(`${RUN_IN_PAGE}(${input})`);
  if (run.language !== options.locale || run.theme !== options.theme) {
    throw new Error(
      `axe: the page is in ${run.language}/${String(run.theme)}, not in ${options.locale}/${options.theme}`,
    );
  }
  if (run.contrastJudged === 0) throw new Error('axe: the contrast rule judged no element of the page');
  return summarizeViolations(run.violations, {
    matches: (target, selector) =>
      page.evaluate<boolean>(
        `!!document.querySelector(${JSON.stringify(target)})?.matches(${JSON.stringify(selector)})`,
      ),
  });
}
