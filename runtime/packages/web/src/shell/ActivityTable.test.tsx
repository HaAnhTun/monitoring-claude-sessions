// FIXTURE: invented data for tests
import type { ControlAuditLine } from '@mcs/shared';
import { screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { createFakeApi, errorResponse, type FakeHandlers } from '../test/fake-api.ts';
import { iso, makeAuthSession, makeInstance } from '../test/fixtures/index.ts';
import { msg } from '../test/msg.ts';
import { renderWithIntl } from '../test/render.tsx';
import { ActivityTable, ConnectedActivityTable } from './ActivityTable.tsx';

const USER = makeInstance({ kind: 'user' });
const HOSTILE = '<img src=x onerror=alert(1)>‮';

function line(seq: number, over: Partial<ControlAuditLine> = {}): ControlAuditLine {
  return {
    v: 1,
    seq,
    t: iso(-600 + seq),
    grant: 'g_000000000001',
    label: 'fixture-grant-1',
    subject: null,
    verb: 'prompt',
    session: 'fixture-term-1',
    outcome: 'ok',
    bytes: 120,
    fp: '0123456789ab',
    count: 1,
    prev: null,
    ...over,
  };
}

const rows = () => screen.getAllByRole('row').slice(1);

describe('ActivityTable', () => {
  it('TC-UI-75 lists the newest line first, and an aggregated read-only row with its count', () => {
    const lines = [line(1, { verb: 'grant_create', session: null }), line(2, { verb: 'ls', count: 41, session: null })];
    renderWithIntl(<ActivityTable lines={lines} />);
    const [newest, oldest] = rows();
    expect(within(newest!).getByText('ls')).toBeTruthy();
    expect(within(newest!).getByText('41')).toBeTruthy();
    expect(within(oldest!).getByText('grant_create')).toBeTruthy();
    expect(within(oldest!).getByText('1')).toBeTruthy();
    expect(screen.getByRole('table', { name: msg('control.activity') })).toBeTruthy();
  });

  it('TC-UI-75 shows the refusal code, the grant and the session, and no size or fingerprint', () => {
    renderWithIntl(<ActivityTable lines={[line(1, { outcome: 'grant_scope' })]} />);
    const row = rows()[0]!;
    expect(within(row).getByText('grant_scope')).toBeTruthy();
    expect(within(row).getByText('fixture-grant-1')).toBeTruthy();
    expect(within(row).getByText('fixture-term-1')).toBeTruthy();
    expect(row.textContent).not.toContain('0123456789ab');
  });

  it('TC-UI-75 says that there is nothing yet', () => {
    renderWithIntl(<ActivityTable lines={[]} />);
    expect(screen.getByText(msg('control.activity.empty'))).toBeTruthy();
  });

  it('TC-UI-72 draws a hostile label as text', () => {
    const { container } = renderWithIntl(<ActivityTable lines={[line(1, { label: HOSTILE })]} />);
    expect(screen.getByText(HOSTILE)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });

  it('TC-UI-75 reads the audit of the server and tells a failure in words', async () => {
    const api = (handlers: FakeHandlers) =>
      createFakeApi({ instance: () => USER, authSession: () => makeAuthSession(true), ...handlers });
    const fake = api({ controlAudit: () => ({ lines: [line(1)], total: 1 }) });
    const first = renderWithIntl(<ConnectedActivityTable />, { api: fake, instance: USER });
    expect(await screen.findByRole('table')).toBeTruthy();
    expect(fake.callsTo('controlAudit')[0]?.query.get('limit')).toBe('200');
    first.unmount();

    const failing = api({ controlAudit: () => errorResponse('control_disabled') });
    renderWithIntl(<ConnectedActivityTable />, { api: failing, instance: USER });
    expect((await screen.findByRole('alert')).textContent).toBe(msg('control.error.control_disabled'));
  });

  it.each(['en', 'vi'] as const)('TC-UI-75 has no axe violation (%s)', async (locale) => {
    const lines = [line(1), line(2, { verb: 'wait', count: 7, label: null, grant: null })];
    const { container } = renderWithIntl(<ActivityTable lines={lines} />, { locale });
    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations).toEqual([]);
  });
});
