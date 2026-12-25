// LH-14: the tab group is the ARIA tabs pattern with automatic activation and holds the content of the active item only.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { renderWithIntl } from '../test/render.tsx';
import { TabGroup } from './TabGroup.tsx';

const items = [
  { id: 'a', title: 'Alpha' },
  { id: 'b', title: 'Beta' },
  { id: 'c', title: 'Gamma' },
];

/** Content with state of its own, so a test sees whether a switch keeps it. */
function Content({ id }: { id: string }) {
  const [born] = useState(id);
  return <p data-testid="content">{`${id} born ${born}`}</p>;
}

function Group({ start = 'a' }: { start?: string }) {
  const [active, setActive] = useState(start);
  return (
    <TabGroup
      label="Panels"
      items={items}
      active={active}
      onSelect={setActive}
      renderPanel={(id) => <Content id={id} />}
    />
  );
}

const tab = (name: string): HTMLElement => screen.getByRole('tab', { name });
const selected = (): string[] => screen.getAllByRole('tab', { selected: true }).map((element) => element.textContent);

describe('LH-14 TabGroup', () => {
  it('has a named tab list, one tab panel labelled by the selected tab and a roving tab index', () => {
    renderWithIntl(<Group start="b" />);
    expect(screen.getByRole('tablist', { name: 'Panels' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(selected()).toEqual(['Beta']);
    expect(screen.getAllByRole('tab').map((element) => element.tabIndex)).toEqual([-1, 0, -1]);
    const panel = screen.getByRole('tabpanel', { name: 'Beta' });
    expect(tab('Beta')).toHaveAttribute('aria-controls', panel.id);
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
  });

  it('renders the active item only, and a switch mounts the other one anew', async () => {
    renderWithIntl(<Group />);
    await userEvent.click(tab('Gamma'));
    expect(screen.getAllByTestId('content').map((element) => element.textContent)).toEqual(['c born c']);
  });

  it('moves and selects with the arrows, wraps around, and takes Home and End', async () => {
    renderWithIntl(<Group />);
    await userEvent.tab();
    expect(tab('Alpha')).toHaveFocus();
    const steps: [string, string][] = [
      ['{ArrowRight}', 'Beta'],
      ['{ArrowRight}', 'Gamma'],
      ['{ArrowRight}', 'Alpha'],
      ['{ArrowLeft}', 'Gamma'],
      ['{Home}', 'Alpha'],
      ['{End}', 'Gamma'],
    ];
    for (const [key, name] of steps) {
      await userEvent.keyboard(key);
      expect(tab(name), key).toHaveFocus();
      expect(selected(), key).toEqual([name]);
    }
  });

  it('leaves an arrow with a modifier to the browser', async () => {
    renderWithIntl(<Group />);
    await userEvent.tab();
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(selected()).toEqual(['Alpha']);
  });

  it('activates with Enter and Space', async () => {
    renderWithIntl(<Group />);
    tab('Beta').focus();
    await userEvent.keyboard('{Enter}');
    expect(selected()).toEqual(['Beta']);
    tab('Gamma').focus();
    await userEvent.keyboard(' ');
    expect(selected()).toEqual(['Gamma']);
  });

  it('goes to the panel with the next Tab', async () => {
    renderWithIntl(<Group />);
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.getByRole('tabpanel')).toHaveFocus();
  });

  it('shows the first item when the active one is not among them', () => {
    renderWithIntl(<Group start="gone" />);
    expect(selected()).toEqual(['Alpha']);
  });
});
