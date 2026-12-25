// The frame of one instance. `frame`: a card named by its heading, with the age of the data and the status line. `bare`: the
// panel draws its own card and heading, and the host adds only the status line. The line is always there (empty while all is
// well), so a report is announced and never remounts the body. A body that holds more than it shows scrolls, and is then a
// named stop of Tab, so the keyboard can scroll it (WCAG 2.1.1).
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import { RelativeTime, useNow } from '../components/RelativeTime.tsx';
import type { PanelViewStatus } from '../lib/panel-status.ts';
import { StatusLine } from '../panels/PanelFrame.tsx';
import type { PanelWebOptions } from '../panels-registry/types.ts';

export interface InstanceFrameProps {
  chrome: PanelWebOptions['chrome'];
  title: string;
  /** 1 only for the panel that owns the heading of the page. */
  headingLevel: 1 | 2;
  /** `null`: the panel has reported no status, so nothing is said and no age is shown. */
  status: PanelViewStatus | null;
  children: ReactNode;
}

/** The instant a status describes, in epoch milliseconds; `null` while nothing has been received. */
function instantOf(status: PanelViewStatus | null): number | null {
  switch (status?.kind) {
    case 'ok':
    case 'partial':
    case 'stale':
      return status.asOf;
    case 'error':
      return status.lastGoodAt;
    case 'loading':
    case undefined:
      return null;
  }
}

function Status({ status }: { status: PanelViewStatus | null }) {
  const ticking = status?.kind === 'stale' || (status?.kind === 'error' && status.lastGoodAt !== null);
  const now = useNow(ticking);
  return (
    <div className="panel-status" role="status" data-kind={status?.kind}>
      {status === null ? null : <StatusLine status={status} errorDetail={undefined} now={now} />}
    </div>
  );
}

/**
 * Whether the box holds more than it shows. It is measured when its size or that of a child of it changes, and when a child
 * comes or goes; what changes inside a child is not watched, which a terminal does with every line.
 */
function useScrolls(box: RefObject<HTMLDivElement | null>): boolean {
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return undefined;
    const measure = (): void => {
      setScrolls(element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1);
    };
    const sizes = new ResizeObserver(measure);
    const watch = (): void => {
      sizes.disconnect();
      sizes.observe(element);
      for (const child of element.children) sizes.observe(child);
      measure();
    };
    watch();
    const children = new MutationObserver(watch);
    children.observe(element, { childList: true });
    return () => {
      sizes.disconnect();
      children.disconnect();
    };
  }, [box]);
  return scrolls;
}

export function InstanceFrame({ chrome, title, headingLevel, status, children }: InstanceFrameProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const scrolls = useScrolls(box);
  if (chrome === 'bare') {
    return (
      <div
        ref={box}
        className="lhost-bare"
        data-status={status?.kind}
        {...(scrolls ? { role: 'group', 'aria-label': title, tabIndex: 0 } : {})}
      >
        <Status status={status} />
        {children}
      </div>
    );
  }
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const instant = instantOf(status);
  return (
    <section className="card lhost-frame" aria-labelledby={titleId} data-status={status?.kind}>
      <header className="lhost-frame__head">
        <Heading id={titleId} className="lhost-frame__title" tabIndex={headingLevel === 1 ? -1 : undefined}>
          {title}
        </Heading>
        {instant === null ? null : (
          <span className="lhost-frame__asof muted">
            <RelativeTime iso={new Date(instant).toISOString()} />
          </span>
        )}
      </header>
      <div
        ref={box}
        className="lhost-frame__body"
        {...(scrolls ? { role: 'group', 'aria-labelledby': titleId, tabIndex: 0 } : {})}
      >
        <Status status={status} />
        {children}
      </div>
    </section>
  );
}
