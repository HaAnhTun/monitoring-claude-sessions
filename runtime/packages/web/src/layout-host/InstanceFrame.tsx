// The frame of one instance. `frame`: a card named by its heading, with the age of the data and the status line. `bare`: the
// panel draws its own card and heading, and the host adds only the status line. The line is always there (empty while all is
// well), so a report is announced and never remounts the body.
import { useId, type ReactNode } from 'react';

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

export function InstanceFrame({ chrome, title, headingLevel, status, children }: InstanceFrameProps) {
  const titleId = useId();
  if (chrome === 'bare') {
    return (
      <div className="lhost-bare" data-status={status?.kind}>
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
      <div className="lhost-frame__body">
        <Status status={status} />
        {children}
      </div>
    </section>
  );
}
