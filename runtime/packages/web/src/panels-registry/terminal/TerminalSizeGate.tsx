// The size floor of a terminal (ADR 0124): the pane is mounted only while its box is at least `TERMINAL_FLOOR_PX`. The view
// skips only a box of zero, and the wire holds a size to 20 by 5 at least, so a sliver would resize the process and its replay
// would keep that reflow. The box takes its size from the slot around it, never from what it holds, so the notice that stands
// in for a pane cannot change the answer. A pane that comes back attaches again through the replay; the process is untouched.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { TERMINAL_FLOOR_PX } from '../../layout-host/constants.ts';

export function TerminalSizeGate({
  domId,
  notice,
  children,
}: {
  /** The id the box carries while the notice stands in for the pane, so "Skip to terminal" still has its target. */
  domId: string;
  notice: ReactNode;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  // `null` until the box is measured, which happens before the first paint
  const [fits, setFits] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return undefined;
    const measure = (): void => {
      setFits(element.clientWidth >= TERMINAL_FLOOR_PX.width && element.clientHeight >= TERMINAL_FLOOR_PX.height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div ref={box} className="workspace-gate" {...(fits === false ? { id: domId, tabIndex: -1 } : {})}>
      {fits === null ? null : fits ? children : notice}
    </div>
  );
}
