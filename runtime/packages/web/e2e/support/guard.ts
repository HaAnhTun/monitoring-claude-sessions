// What a browser page did that no page of the app may do (CAW-171): a dialog, a popup, an uncaught error, a `console.error`, a
// violation of the Content-Security-Policy, and a request or socket to another origin. The specs attach it to a context before
// its first navigation, and read it after the walk. The one known violation of the product (the `eval` probe of zod, pinned by
// `KNOWN_EVAL_PROBE` of the terminal fixture) is accepted once per document, like there.
import type { BrowserContext, Page } from '@playwright/test';

import { KNOWN_EVAL_PROBE } from '../terminal/fixture.ts';

export interface GuardedRequest {
  /** `http://host:port` of the request; the origin of a socket is written with `http` too. `null` for a `data:` URL. */
  readonly origin: string | null;
  readonly pathname: string;
  /** The resource type of the browser, or `websocket`. */
  readonly kind: string;
}

export interface Violation {
  readonly directive: string;
  readonly blocked: string;
}

export interface PageGuard {
  /** Dialogs, popups, uncaught errors, console errors and every violation but the pinned one. */
  readonly problems: string[];
  /** Every violation, the pinned one included. */
  readonly violations: Violation[];
  readonly requests: GuardedRequest[];
}

const BINDING = '__mcsGuardViolation';

/** Runs in every document before its own scripts. It is text: this project is checked without the types of a browser. */
const REPORT_VIOLATIONS = `document.addEventListener('securitypolicyviolation', (event) => {
  const report = globalThis[${JSON.stringify(BINDING)}];
  if (typeof report !== 'function') return;
  void report(JSON.stringify({
    directive: event.violatedDirective,
    blocked: event.blockedURI,
    source: event.sourceFile || '',
    document: String(performance.timeOrigin),
  }));
});`;

function requestOf(url: string, kind: string): GuardedRequest {
  const parsed = new URL(url);
  if (parsed.protocol === 'data:') return { origin: null, pathname: '', kind };
  return { origin: `${parsed.protocol.replace(/^ws/, 'http')}//${parsed.host}`, pathname: parsed.pathname, kind };
}

function field(value: unknown, name: string): string {
  if (typeof value !== 'object' || value === null) return '';
  const found: unknown = Reflect.get(value, name);
  return typeof found === 'string' ? found : '';
}

export async function guardContext(context: BrowserContext): Promise<PageGuard> {
  const guard: PageGuard = { problems: [], violations: [], requests: [] };
  const probed = new Set<string>();

  await context.exposeBinding(BINDING, (_source, detail: unknown) => {
    const event: unknown = typeof detail === 'string' ? JSON.parse(detail) : null;
    const violation = { directive: field(event, 'directive'), blocked: field(event, 'blocked') };
    guard.violations.push(violation);
    const source = field(event, 'source');
    const document = field(event, 'document');
    const pinned =
      violation.directive === KNOWN_EVAL_PROBE.directive &&
      violation.blocked === KNOWN_EVAL_PROBE.blocked &&
      source !== '' &&
      new URL(source).pathname.startsWith(KNOWN_EVAL_PROBE.sourcePrefix) &&
      !probed.has(document);
    if (pinned) probed.add(document);
    else guard.problems.push(`securitypolicyviolation: ${violation.directive} blocked ${violation.blocked}`);
  });
  await context.addInitScript(REPORT_VIOLATIONS);

  const watch = (page: Page): void => {
    page.on('console', (message) => {
      if (message.type() === 'error') guard.problems.push(`console.error: ${message.text()}`);
    });
    page.on('pageerror', (error) => {
      guard.problems.push(`uncaught: ${error.message}`);
    });
    page.on('dialog', (dialog) => {
      guard.problems.push(`dialog: a ${dialog.type()} dialog opened`);
      void dialog.dismiss().catch(() => undefined);
    });
    page.on('popup', () => {
      guard.problems.push('popup: a window opened');
    });
    page.on('websocket', (socket) => {
      guard.requests.push(requestOf(socket.url(), 'websocket'));
    });
  };
  context.on('page', watch);
  // the event is only for later pages; the `page` fixture of a test exists before the guard
  for (const page of context.pages()) watch(page);
  context.on('request', (request) => {
    guard.requests.push(requestOf(request.url(), request.resourceType()));
  });
  return guard;
}
