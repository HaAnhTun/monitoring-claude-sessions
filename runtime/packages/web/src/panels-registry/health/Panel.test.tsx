// LH-10 (ADR 0124): the health panel. It has no setting, so two instances are compared as they are: one request, separate ids,
// the address unchanged, in English and Vietnamese, and what it reports to its frame.
import { act, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { createFakeApi } from '../../test/fake-api.ts';
import { makeHealth, makeInstance } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost, renderPanel } from '../../test/panel-host.tsx';
import { renderWithIntl, type RenderOptions } from '../../test/render.tsx';
import { definition, web } from './definition.ts';
import Panel from './Panel.tsx';

const INSTANCE = makeInstance();

const healthApi = () => createFakeApi({ instance: () => INSTANCE, health: () => makeHealth() });

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function two(options: RenderOptions = {}) {
  return renderWithIntl(
    <>
      <section aria-label="first">
        <Panel instanceId="one" config={{}} host={createTestHost({ instanceId: 'one' }).host} />
      </section>
      <section aria-label="second">
        <Panel instanceId="two" config={{}} host={createTestHost({ instanceId: 'two' }).host} />
      </section>
      <Address />
    </>,
    { api: healthApi(), ...options },
  );
}

const part = (name: string) => within(screen.getByRole('region', { name }));

describe('LH-10 the health panel', () => {
  it('has no setting and lets the host draw its heading', () => {
    expect(definition.fields).toEqual([]);
    expect(web.chrome).toBe('frame');
  });

  it('draws the cards in two instances on one request, with no id twice and no change of the address', async () => {
    const { api, container } = two();
    await waitFor(() => {
      expect(screen.getAllByRole('heading', { level: 3, name: msg('settings.health.database') })).toHaveLength(2);
    });
    expect(part('first').getByRole('heading', { level: 3, name: msg('live.section.server') })).toBeInTheDocument();
    expect(part('second').getByRole('heading', { level: 3, name: msg('live.section.server') })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(api.callsTo('health')).toHaveLength(1);
    const ids = [...container.querySelectorAll('[id]')].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(/^\/$/);
    expect(api.violations).toEqual([]);
  });

  it('speaks Vietnamese', async () => {
    two({ locale: 'vi' });
    expect(
      await screen.findAllByRole('heading', { name: msg('settings.health.database', undefined, 'vi') }),
    ).toHaveLength(2);
  });

  it('reports the age of the data, and a failed refresh with the cards kept', async () => {
    const api = healthApi();
    const { record, queryClient } = renderPanel(Panel, { config: {}, api });
    await screen.findByRole('heading', { name: msg('settings.health.database') });
    await waitFor(() => {
      expect(record.statuses.at(-1)?.kind).toBe('ok');
    });
    api.handlers.health = () => new Response('no', { status: 500 });
    await act(() => queryClient.refetchQueries());
    await waitFor(() => {
      expect(record.statuses.at(-1)).toMatchObject({ kind: 'error', lastGoodAt: expect.any(Number) as number });
    });
    expect(screen.getByRole('heading', { name: msg('settings.health.database') })).toBeInTheDocument();
  });
});
