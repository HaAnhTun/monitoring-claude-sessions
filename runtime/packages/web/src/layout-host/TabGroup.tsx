// A tab group of the layout (ADR 0125): the ARIA tabs pattern with automatic activation. It holds the content of the active
// item only, so a hidden panel is not mounted. There is no key that closes a tab: a layout is edited through its document.
import { Fragment, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabGroupProps {
  /** The name of the tab list. */
  readonly label: string;
  readonly items: readonly { readonly id: string; readonly title: string }[];
  readonly active: string;
  readonly onSelect: (id: string) => void;
  readonly renderPanel: (id: string) => ReactNode;
}

/** Where a key leads from the item at `from` among `count`, or `undefined` for a key that is not of the pattern. */
function targetOf(key: string, from: number, count: number): number | undefined {
  switch (key) {
    case 'ArrowLeft':
      return (from - 1 + count) % count;
    case 'ArrowRight':
      return (from + 1) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return undefined;
  }
}

export function TabGroup({ label, items, active, onSelect, renderPanel }: TabGroupProps) {
  const base = useId();
  const tabs = useRef(new Map<string, HTMLButtonElement>());
  const current = items.find((item) => item.id === active)?.id ?? items[0]?.id ?? '';
  const tabId = (id: string): string => `${base}tab-${id}`;
  const panelId = `${base}panel`;

  const onKeyDown = (event: KeyboardEvent, from: number): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const to = targetOf(event.key, from, items.length);
    const next = to === undefined ? undefined : items[to];
    if (next === undefined) return;
    event.preventDefault();
    onSelect(next.id);
    tabs.current.get(next.id)?.focus();
  };

  return (
    <div className="lhost-tabs">
      <div role="tablist" aria-label={label} className="lhost-tabs__list">
        {items.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              if (element === null) tabs.current.delete(item.id);
              else tabs.current.set(item.id, element);
            }}
            type="button"
            role="tab"
            id={tabId(item.id)}
            className="lhost-tab"
            aria-selected={item.id === current}
            aria-controls={panelId}
            tabIndex={item.id === current ? 0 : -1}
            onClick={() => {
              onSelect(item.id);
            }}
            onKeyDown={(event) => {
              onKeyDown(event, index);
            }}
          >
            {item.title}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={tabId(current)} className="lhost-tabs__panel" tabIndex={0}>
        <Fragment key={current}>{renderPanel(current)}</Fragment>
      </div>
    </div>
  );
}
