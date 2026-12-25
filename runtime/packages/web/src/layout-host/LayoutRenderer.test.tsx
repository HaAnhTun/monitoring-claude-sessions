// LH-14: the structure of the renderer and the keys of its separators. happy-dom computes no layout, so the panels and groups
// are given a box here; the geometry itself is proved in a browser.
// LH-06: only the renderer imports the splitter library.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

import { DEFAULT_LAYOUT, type LayoutDocument, type LayoutNode } from '@mcs/shared/layout';
import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { MIXED, NESTED, WEIGHTS } from './__fixtures__/layouts.ts';
import { messages } from './i18n.ts';
import { toRenderTree } from './layout-adapter.ts';
import { LayoutRenderer } from './LayoutRenderer.tsx';

/** The length of the whole layout in these tests, along either axis. */
const LENGTH = 1000;
const SEPARATOR = 4;

/** While set, nothing has a box, as in a subtree that is not shown. */
let hidden = false;

/** The size of a child of a group: its panels share the length equally. */
function sizeOf(element: Element): number {
  if (hidden) return 0;
  if (element.hasAttribute('data-group')) return LENGTH;
  if (element.hasAttribute('data-separator')) return SEPARATOR;
  if (!element.hasAttribute('data-panel')) return 0;
  return LENGTH / (element.parentElement?.querySelectorAll(':scope > [data-panel]').length ?? 1);
}

/** Where an element starts among the children of its group, so the library can tell which panels a separator parts. */
function startOf(element: Element): number {
  let start = 0;
  for (let before = element.previousElementSibling; before !== null; before = before.previousElementSibling) {
    start += sizeOf(before);
  }
  return start;
}

/** A `ResizeObserver` that reports when the test says so. */
function stubObservers(): { report: () => void } {
  const observers = new Map<ResizeObserver, { callback: ResizeObserverCallback; targets: Set<Element> }>();
  vi.stubGlobal(
    'ResizeObserver',
    class implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observers.set(this, { callback, targets: new Set() });
      }
      observe(target: Element): void {
        observers.get(this)?.targets.add(target);
      }
      unobserve(target: Element): void {
        observers.get(this)?.targets.delete(target);
      }
      disconnect(): void {
        observers.delete(this);
      }
    },
  );
  return {
    report() {
      for (const [observer, { callback, targets }] of [...observers]) {
        const entries = [...targets].map((target) => ({
          target,
          borderBoxSize: [{ inlineSize: sizeOf(target), blockSize: sizeOf(target) }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
          contentRect: new DOMRect(0, 0, sizeOf(target), sizeOf(target)),
        }));
        callback(entries, observer);
      }
    },
  };
}

beforeEach(() => {
  hidden = false;
  const boxes = { offsetWidth: sizeOf, offsetHeight: sizeOf, offsetLeft: startOf, offsetTop: startOf };
  for (const [name, read] of Object.entries(boxes) as [keyof typeof boxes, (element: Element) => number][]) {
    vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (this: HTMLElement) {
      return read(this);
    });
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(startOf(this), startOf(this), sizeOf(this), sizeOf(this));
  });
});

/** Content with state of its own, so a test sees whether an instance took over the state of another. */
function Content({ id }: { id: string }) {
  const [born] = useState(id);
  return <p data-testid={`panel-${id}`}>{born}</p>;
}

const renderPanel = (id: string) => <Content id={id} />;

interface HarnessProps {
  root: LayoutNode;
  documentKey?: string;
}

function Harness({ root, documentKey = 'h1' }: HarnessProps) {
  const [picks, setPicks] = useState<ReadonlyMap<string, string>>(new Map());
  const tree = toRenderTree(root, { documentKey, minOf: () => 0, titleOf: (id) => `T ${id}` });
  return (
    <LayoutRenderer
      tree={tree}
      picks={picks}
      onPick={(group, panel) => {
        setPicks((last) => new Map(last).set(group, panel));
      }}
      renderPanel={renderPanel}
    />
  );
}

const draw = (doc: LayoutDocument, locale: 'en' | 'vi' = 'en') =>
  renderWithIntl(<Harness root={doc.root} />, { locale });

const separatorName = (first: string, second: string, locale: 'en' | 'vi' = 'en'): string =>
  scopedMsg(messages, 'separator.label', { first: `T ${first}`, second: `T ${second}` }, locale);

const grows = (id: string): number => {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`no element ${id}`);
  return Number(element.style.flexGrow);
};

const panelIds = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-panel]')].map((element) => element.id);

describe('LH-14 LayoutRenderer', () => {
  it('draws a group for each split, a separator between neighbours and every visible panel once', () => {
    const { container } = draw(MIXED);
    expect(container.querySelectorAll('[data-group]')).toHaveLength(2);
    expect(screen.getAllByRole('separator')).toHaveLength(3);
    for (const id of ['projects', 'agent-a', 'monitor', 'errors']) {
      expect(screen.getByTestId(`panel-${id}`)).toBeInTheDocument();
    }
    // the inactive tab has no content
    expect(screen.queryByTestId('panel-activity')).toBeNull();
    expect(screen.getByRole('tablist', { name: scopedMsg(messages, 'tabs.label') })).toBeInTheDocument();
  });

  it.each(['en', 'vi'] as const)('names a separator after its neighbours (%s)', (locale) => {
    draw(MIXED, locale);
    expect(screen.getByRole('separator', { name: separatorName('projects', 'agent-a', locale) })).toBeInTheDocument();
    expect(screen.getByRole('separator', { name: separatorName('agent-a', 'monitor', locale) })).toBeInTheDocument();
    expect(screen.getByRole('separator', { name: separatorName('monitor', 'activity', locale) })).toBeInTheDocument();
  });

  it('gives the library ids of its own, so no panel takes over an id of the page', () => {
    const { container } = draw(DEFAULT_LAYOUT);
    expect(panelIds(container)).toEqual(['lhost.root.projects', 'lhost.root.terminal']);
    expect(document.getElementById('terminal')).toBeNull();
  });

  it('keeps the ids of nested groups apart', () => {
    const { container } = draw(NESTED);
    const ids = panelIds(container);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('lhost.root.1.s.agent-b');
    expect(ids).toContain('lhost.root.1.0.agent-b');
  });

  it('gives a fixed child its pixels and equal weights the rest', () => {
    draw(DEFAULT_LAYOUT);
    expect(grows('lhost.root.projects')).toBeCloseTo(32, 1);
    expect(grows('lhost.root.terminal')).toBeCloseTo(68, 1);
  });

  it('shares what a fixed child leaves by the weights, once the library has measured', () => {
    draw(MIXED);
    // 320 of the 1000 px of the group; the other 68 percent as 5 to 3
    expect(grows('lhost.root.projects')).toBeCloseTo(32, 1);
    expect(grows('lhost.root.agent-a')).toBeCloseTo(42.5, 1);
    expect(grows('lhost.root.s.monitor')).toBeCloseTo(25.5, 1);
  });

  it('shares by the weights in StrictMode too', () => {
    renderWithIntl(
      <StrictMode>
        <Harness root={MIXED.root} />
      </StrictMode>,
    );
    expect(grows('lhost.root.agent-a')).toBeCloseTo(42.5, 1);
  });

  it('shares by the weights when the group gets its size after it mounted', () => {
    const observers = stubObservers();
    hidden = true;
    draw(MIXED);
    hidden = false;
    act(() => {
      observers.report();
    });
    expect(grows('lhost.root.projects')).toBeCloseTo(32, 1);
    expect(grows('lhost.root.agent-a')).toBeCloseTo(42.5, 1);
    expect(grows('lhost.root.s.monitor')).toBeCloseTo(25.5, 1);
  });

  it('keeps the size the person gave a separator when the page renders again', () => {
    const { rerender } = draw(MIXED);
    const [first] = screen.getAllByRole('separator');
    fireEvent.keyDown(first ?? document.body, { key: 'ArrowRight' });
    const after = grows('lhost.root.projects');
    expect(after).toBeCloseTo(37, 1);
    rerender(<Harness root={{ ...MIXED.root }} />);
    expect(grows('lhost.root.projects')).toBeCloseTo(after, 1);
  });

  it('moves a separator with the arrows of its axis, and to the ends with Home and End', () => {
    draw(WEIGHTS);
    const separator = screen.getByRole('separator');
    expect(separator).toHaveAttribute('aria-orientation', 'horizontal');
    expect(separator).toHaveAttribute('tabindex', '0');
    const value = (): number => Number(separator.getAttribute('aria-valuenow'));
    expect(value()).toBeCloseTo(37.5, 1);
    fireEvent.keyDown(separator, { key: 'ArrowDown' });
    expect(value()).toBeCloseTo(42.5, 1);
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(value()).toBeCloseTo(42.5, 1);
    fireEvent.keyDown(separator, { key: 'ArrowUp' });
    expect(value()).toBeCloseTo(37.5, 1);
    fireEvent.keyDown(separator, { key: 'End' });
    expect(value()).toBeCloseTo(100, 1);
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(value()).toBeCloseTo(0, 1);
  });

  it('switches a tab through the picks of the page', async () => {
    draw(MIXED);
    await userEvent.click(screen.getByRole('tab', { name: 'T activity' }));
    expect(screen.getByTestId('panel-activity')).toBeInTheDocument();
    expect(screen.queryByTestId('panel-errors')).toBeNull();
  });

  it('draws one tab group or one panel without a split', () => {
    const { container } = renderWithIntl(<Harness root={{ type: 'tabs', active: 'b', items: ['a', 'b'] }} />);
    expect(screen.getByTestId('panel-b')).toBeInTheDocument();
    expect(container.querySelector('[data-group]')).toBeNull();
  });

  it('never gives an instance the state of the one that stood at its place', () => {
    const { rerender } = renderWithIntl(<Harness root={{ type: 'panel', id: 'a' }} />);
    rerender(<Harness root={{ type: 'panel', id: 'b' }} />);
    expect(screen.getByTestId('panel-b')).toHaveTextContent('b');
  });
});

describe('LH-06 the splitter library', () => {
  const SRC = resolve(import.meta.dirname, '..');

  it('is imported by the renderer and by no other file of the web sources', () => {
    const importers = readdirSync(SRC, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name))
      .map((entry) => resolve(entry.parentPath, entry.name))
      .filter((file) => /['"]react-resizable-panels['"]/.test(readFileSync(file, 'utf8')))
      .map((file) =>
        file
          .slice(SRC.length + 1)
          .split(sep)
          .join('/'),
      );
    expect(importers).toEqual(['layout-host/LayoutRenderer.tsx']);
  });
});
