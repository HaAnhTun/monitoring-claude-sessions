// The accessibility run over every page in happy-dom (CAW-172, ADR 0077 decision 2): each page of the page matrix, with the other
// tabs of the session page and the other sections of Settings, in English and Vietnamese, and each menu, popover and dialog that a
// static scan misses (those of the Workspace and of a narrow window too), has no axe violation of WCAG 2.0 A and AA, 2.1 AA and
// 2.2 AA. Colour contrast is off here, because happy-dom
// computes no styles: `lib/tokens-contrast.test.ts` holds the token pairs and `e2e/specs/a11y.spec.ts` runs it in the real browser.
// The last tests prove that the scan is not idle and that a report holds no page text.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from './app/routes.tsx';
import { MQ_LIST_OVERLAY, MQ_SHEET } from './state/use-media-query.ts';
import { TerminalSeamsContext } from './terminal/seams.ts';
import {
  AXE_EXCLUSIONS,
  AXE_TAGS,
  scrubSelector,
  summarizeViolations,
  type AxeViolation,
  type RawViolation,
} from './test/axe-rules.ts';
import { createFakeApi, errorResponse, type FakeHandlers } from './test/fake-api.ts';
import { createFakeEventSources } from './test/fake-event-source.ts';
import { fakeSeams, stubResizeObserver, stubTerminalGates } from './test/fake-terminal.ts';
import { makeResumeEligibility } from './test/fixtures/index.ts';
import { msg } from './test/msg.ts';
import { CONTRACT_PAGES, PAGE_MATRIX, matrixInstance, type ContractPageSpec } from './test/page-matrix.ts';
import { renderWithIntl } from './test/render.tsx';
import { preloadWorkspaceChunks } from './test/workspace-rig.tsx';

type Locale = 'en' | 'vi';
const LOCALES: readonly Locale[] = ['en', 'vi'];

/** A page holds a few hundred elements and axe walks them once per rule: more than the default on a shared machine. */
const PAGE_TIMEOUT_MS = 60_000;

/** Scans the whole document (the title and the language of the page are rules too), or one element of it. */
async function scan(context: Element = document.documentElement): Promise<AxeViolation[]> {
  const result = await axe.run(context, {
    runOnly: { type: 'tag', values: [...AXE_TAGS] },
    rules: { 'color-contrast': { enabled: false } },
  });
  return summarizeViolations(result.violations, {
    matches: (target, selector) => document.querySelector(target)?.matches(selector) === true,
  });
}

/** Renders the real shell around the real page and waits until its data is drawn. */
async function openPage(spec: ContractPageSpec, locale: Locale, handlers: FakeHandlers = {}): Promise<void> {
  const entry = PAGE_MATRIX.find((candidate) => candidate.id === spec.route);
  if (entry === undefined) throw new Error(`no case of the page matrix for ${spec.route}`);
  const path = spec.query === undefined ? entry.path : `${entry.path.split('?')[0] ?? ''}?${spec.query}`;
  const instance = matrixInstance();
  const api = createFakeApi({ ...entry.handlers(), instance: () => instance, ...handlers });
  // happy-dom cannot run xterm: a selected terminal is drawn with the fake engine
  const { seams } = fakeSeams();
  renderWithIntl(<AppRoutes />, {
    route: path,
    api,
    instance,
    locale,
    wrap: (children) => <TerminalSeamsContext value={seams}>{children}</TerminalSeamsContext>,
  });
  await screen.findByRole('heading', { level: 1, name: entry.heading(locale) });
  await waitFor(() => {
    expect(document.querySelector(spec.content), spec.content).not.toBeNull();
    expect(document.querySelectorAll('main .skeleton, main [aria-busy="true"]')).toHaveLength(0);
  });
  // a page that failed to load would be scanned without its content
  expect(document.querySelectorAll('.state--error')).toHaveLength(0);
}

function contractPage(id: string): ContractPageSpec {
  const found = CONTRACT_PAGES.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no contract page '${id}'`);
  return found;
}

/** A state a static scan misses: the page it opens on, the steps that open it and what proves that it is open. */
interface OpenState {
  readonly id: string;
  readonly page: string;
  /** Answers that replace those of the page matrix. */
  readonly handlers?: FakeHandlers;
  /** The media query that holds, for what only a narrow window shows: happy-dom has no window size. */
  readonly media?: string;
  readonly open: (user: ReturnType<typeof userEvent.setup>, locale: Locale) => Promise<HTMLElement>;
}

const userMenu = async (user: ReturnType<typeof userEvent.setup>, locale: Locale): Promise<HTMLElement> => {
  await user.click(await screen.findByRole('button', { name: msg('menu.trigger', undefined, locale) }));
  return screen.findByRole('menu', { name: msg('menu.trigger', undefined, locale) });
};

const popover = async (user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement): Promise<HTMLElement> => {
  await user.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const panel = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
  if (panel === null) throw new Error('the popover has no panel');
  return panel;
};

/** The element of a selector once the page has drawn it. */
async function drawn(selector: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(selector);
    if (found === null) throw new Error(`nothing matches ${selector}`);
    return found;
  });
}

const popoverAt = async (user: ReturnType<typeof userEvent.setup>, selector: string): Promise<HTMLElement> =>
  popover(user, await drawn(selector));

const clickAt = async (user: ReturnType<typeof userEvent.setup>, selector: string): Promise<void> => {
  await user.click(await drawn(selector));
};

function stubMedia(matching: string): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    matches: query === matching,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

const OPEN_STATES: readonly OpenState[] = [
  {
    id: 'Live popover',
    page: 'overview',
    open: async (user) => {
      const trigger = document.querySelector<HTMLElement>('.live-control button');
      if (trigger === null) throw new Error('the page has no Live control');
      return popover(user, trigger);
    },
  },
  { id: 'user menu', page: 'overview', open: userMenu },
  {
    id: 'shortcuts dialog',
    page: 'session-detail-transcript',
    open: async (user, locale) => {
      await userMenu(user, locale);
      await user.click(screen.getByRole('menuitem', { name: msg('menu.shortcuts', undefined, locale) }));
      return screen.findByRole('dialog', { name: msg('shortcuts.title', undefined, locale) });
    },
  },
  {
    id: 'filters popover of Sessions',
    page: 'sessions',
    open: async (user, locale) =>
      popover(user, await screen.findByRole('button', { name: msg('filters.more', undefined, locale) })),
  },
  {
    id: 'filters popover of Activity',
    page: 'activity',
    open: async (user, locale) =>
      popover(user, await screen.findByRole('button', { name: msg('filters.more', undefined, locale) })),
  },
  {
    id: 'column chooser',
    page: 'sessions',
    open: async (user, locale) =>
      popover(user, await screen.findByRole('button', { name: msg('sessions.columns.button', undefined, locale) })),
  },
  {
    id: 'state filter of Sessions',
    page: 'sessions',
    open: (user) => popoverAt(user, 'main .filter-bar__row > .popover > button'),
  },
  {
    id: 'info tip of a token tile',
    page: 'overview',
    open: (user) => popoverAt(user, 'main [data-metric="tokens.output"] .info-tip button'),
  },
  {
    id: 'Show popover of the transcript',
    page: 'session-detail-transcript',
    open: (user) => popoverAt(user, '.tv-menus > .popover:first-child > button'),
  },
  {
    id: 'More popover of the transcript',
    page: 'session-detail-transcript',
    open: (user) => popoverAt(user, '.tv-menus > .popover:last-child > button'),
  },
  {
    id: 'evidence popover of a session',
    page: 'session-detail-transcript',
    open: (user) => popoverAt(user, '.session-header__state .popover > button'),
  },
  {
    id: 'token breakdown of a session',
    page: 'session-detail-transcript',
    open: (user) => popoverAt(user, '.session-stat--tokens .popover > button'),
  },
  {
    id: 'details of a session',
    page: 'session-detail-transcript',
    open: async (user) => {
      await clickAt(user, 'main .session-frame__row .disclosure__toggle');
      return drawn('main .session-details');
    },
  },
  {
    id: 'navigation sheet',
    page: 'sessions',
    media: MQ_SHEET,
    open: async (user, locale) => {
      await user.click(screen.getByRole('button', { name: msg('shell.menu.open', undefined, locale) }));
      return screen.findByRole('dialog', { name: msg('shell.menu.title', undefined, locale) });
    },
  },
  {
    id: 'project list over the Workspace',
    page: 'workspace',
    media: MQ_LIST_OVERLAY,
    open: async (user, locale) => {
      await clickAt(user, '.workspace-pane [aria-controls="project-list"], .workspace-pane .state__actions .btn-quiet');
      const list = await screen.findByRole('dialog', { name: msg('workspace.sidebar.label', undefined, locale) });
      await drawn('.workspace-recent__row');
      return list;
    },
  },
  {
    id: 'dialog of a new session',
    page: 'workspace',
    open: async (user, locale) => {
      await clickAt(user, '.workspace-folder [data-nav-id^="new:"]');
      return screen.findByRole('dialog', { name: msg('workspace.dialog.new.title', undefined, locale) });
    },
  },
  {
    id: 'dialog of a folder path',
    page: 'workspace',
    handlers: { terminalPickFolder: () => errorResponse('terminal_unavailable') },
    open: async (user, locale) => {
      await clickAt(user, '.workspace-sidebar [data-nav-id="other-folder"]');
      return screen.findByRole('dialog', { name: msg('workspace.dialog.folder.title', undefined, locale) });
    },
  },
  {
    id: 'dialog that stops a session',
    page: 'workspace',
    open: async (user, locale) => {
      await clickAt(user, '.workspace-sidebar .workspace-session a');
      await user.click(await screen.findByRole('button', { name: msg('workspace.pane.stop', undefined, locale) }));
      return screen.findByRole('dialog', { name: msg('workspace.dialog.stop.title', undefined, locale) });
    },
  },
  {
    id: 'dialog that resumes a session',
    page: 'workspace',
    handlers: { sessionResume: () => makeResumeEligibility(1) },
    open: async (user, locale) => {
      await clickAt(user, '.workspace-recent__row [data-nav-id^="resume:"]');
      const dialog = await screen.findByRole('dialog', {
        name: msg('workspace.dialog.resume.title', undefined, locale),
      });
      // the answer of the server is drawn, not only the question to it
      await within(dialog).findByRole('button', { name: msg('workspace.dialog.resume.confirm', undefined, locale) });
      return dialog;
    },
  },
];

beforeAll(preloadWorkspaceChunks, 60_000);

beforeEach(() => {
  // The Workspace reads the size of its pane and opens the event stream of the terminals: happy-dom has neither.
  stubResizeObserver();
  stubTerminalGates();
  const sources = createFakeEventSources();
  function FakeEventSourceConstructor(url: string) {
    return sources.factory(url);
  }
  vi.stubGlobal('EventSource', FakeEventSourceConstructor);
  // the document outlives a test: a page that sets no title or no language must not inherit them
  document.title = '';
  document.documentElement.removeAttribute('lang');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(LOCALES)('accessibility in %s', (locale) => {
  it.each(CONTRACT_PAGES)(
    'has no axe violation on $id',
    async (spec) => {
      await openPage(spec, locale);
      expect(await scan()).toEqual([]);
    },
    PAGE_TIMEOUT_MS,
  );

  it.each(OPEN_STATES)(
    'has no axe violation with the $id open',
    async (state) => {
      const user = userEvent.setup();
      if (state.media !== undefined) stubMedia(state.media);
      await openPage(contractPage(state.page), locale, state.handlers);
      const opened = await state.open(user, locale);
      expect(opened).toBeInTheDocument();
      expect(await scan()).toEqual([]);
    },
    PAGE_TIMEOUT_MS,
  );
});

/** A page made to fail, built beside the app and removed by the test that uses it. */
function badMarkup(): HTMLElement {
  const root = document.createElement('main');
  const image = document.createElement('img');
  image.setAttribute('src', 'fixture.png');
  const button = document.createElement('button');
  button.setAttribute('type', 'button');
  const hidden = document.createElement('div');
  hidden.setAttribute('aria-hidden', 'true');
  const link = document.createElement('a');
  link.setAttribute('href', '#fixture');
  link.textContent = 'FIXTURE hidden link';
  hidden.append(link);
  const field = document.createElement('input');
  field.setAttribute('type', 'text');
  root.append(image, button, hidden, field);
  document.body.append(root);
  return root;
}

describe('the scan is not idle', () => {
  it('reports an image without a text, a button without a name, a field without a label and a hidden link', async () => {
    const root = badMarkup();
    try {
      const violations = await scan(root);
      expect(violations.map((violation) => violation.id).sort()).toEqual([
        'aria-hidden-focus',
        'button-name',
        'image-alt',
        'label',
      ]);
      for (const violation of violations) {
        expect(violation.count, violation.id).toBe(1);
        expect(violation.selectors, violation.id).toHaveLength(1);
        expect(violation.impact, violation.id).not.toBe('');
        expect(violation.helpUrl, violation.id).toMatch(/^https:\/\//);
      }
      expect(JSON.stringify(violations)).not.toContain('FIXTURE');
    } finally {
      root.remove();
    }
  });

  it('holds the whole document: one with no title and no language is reported', async () => {
    const violations = await scan();
    expect(violations.map((violation) => violation.id).sort()).toEqual(['document-title', 'html-has-lang']);
  });
});

const raw = (id: string, targets: readonly string[]): RawViolation => ({
  id,
  impact: 'serious',
  helpUrl: 'https://example.invalid/rule',
  nodes: targets.map((target) => ({ target: [target] })),
});

describe('the report', () => {
  it('counts the elements of a rule and names three of them at most', async () => {
    const [violation] = await summarizeViolations([raw('label', ['#a', '#b', '#c', '#d'])], { matches: () => false });
    expect(violation).toMatchObject({ id: 'label', impact: 'serious', count: 4, selectors: ['#a', '#b', '#c'] });
  });

  it('takes the values of attributes out of a selector: they can be text of the page', async () => {
    expect(scrubSelector('button[aria-label="FIXTURE secret name"]')).toBe('button[aria-label]');
    expect(scrubSelector('a[href$=\'sessions\'] > div[title="a ] b \\" c"].row')).toBe('a[href] > div[title].row');
    expect(scrubSelector('input[type=text]:nth-child(2)')).toBe('input[type]:nth-child(2)');
    expect(scrubSelector('.plain > #id')).toBe('.plain > #id');
    const [violation] = await summarizeViolations([raw('label', ['span[title="FIXTURE title"]'])], {
      matches: () => false,
    });
    expect(violation?.selectors).toEqual(['span[title]']);
  });

  it('drops only the elements an exclusion names, for its rule only', async () => {
    const exclusions = [{ rule: 'label', selector: '.allowed', reason: 'FIXTURE reason' }];
    const matches = (target: string, selector: string): boolean => target === selector;
    const violations = await summarizeViolations(
      [raw('label', ['.allowed', '.other']), raw('image-alt', ['.allowed']), raw('button-name', [])],
      { exclusions, matches },
    );
    expect(violations.map(({ id, selectors }) => [id, selectors])).toEqual([
      ['label', ['.other']],
      ['image-alt', ['.allowed']],
    ]);
    expect(await summarizeViolations([raw('label', ['.allowed'])], { exclusions, matches })).toEqual([]);
  });

  it('has a rule, a selector and a written reason for every exclusion', () => {
    for (const exclusion of AXE_EXCLUSIONS) {
      expect(exclusion.rule.trim()).not.toBe('');
      expect(exclusion.selector.trim()).not.toBe('');
      expect(exclusion.reason.trim()).not.toBe('');
    }
  });
});
