// The `control` frame of the terminal event feed over real HTTP and the real control plane (CAW-100, design 5.13 and 6.4): the
// view is in the opening of a stream, a new one with the next `version` follows what a person or a program changes, and no
// frame holds a bearer.
import { request, type IncomingMessage } from 'node:http';

import { TerminalEventSchemas, routes, type ControlEvent } from '@mcs/shared';
import { waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { closeControlStacks, startControlStack, type ControlStack } from './helpers/control-stack.ts';

const feeds: { close(): void }[] = [];
afterEach(async () => {
  for (const feed of feeds.splice(0)) feed.close();
  await closeControlStacks();
});

/** A raw client of the event stream: every byte it saw and its `control` frames. */
async function openFeed(s: ControlStack) {
  let raw = '';
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: s.port,
        path: routes.terminalEvents.path,
        headers: { Cookie: s.cookie },
        agent: false,
      },
      resolve,
    );
    req.on('error', reject);
    req.end();
    feeds.push({ close: () => req.destroy() });
  });
  expect(res.statusCode).toBe(200);
  res.setEncoding('utf8');
  res.on('data', (text: string) => {
    raw += text;
  });
  res.on('error', () => undefined);
  const events = (): string[] => [...raw.matchAll(/^event: (\w+)$/gm)].map((match) => match[1] ?? '');
  const controls = (): ControlEvent[] =>
    [...raw.matchAll(/^event: control\ndata: (.*)\n\n/gm)].map((match) =>
      TerminalEventSchemas.control.parse(JSON.parse(match[1] ?? '')),
    );
  const next = async (predicate: (frame: ControlEvent) => boolean, what: string): Promise<ControlEvent> => {
    await waitFor(() => controls().some(predicate), { what });
    const found = controls().find(predicate);
    if (found === undefined) throw new Error(what);
    return found;
  };
  return { raw: () => raw, events, controls, next };
}

describe('TC-CTL-88 the control frame on the events feed', () => {
  it('opens with the view after the sessions, and follows the switch, a grant, a session, Pause and a revoke', async () => {
    const s = await startControlStack();
    const feed = await openFeed(s);
    await waitFor(() => feed.controls().length === 1, { what: 'the opening frames' });
    expect(feed.events()).toEqual(['hello', 'sessions', 'control']);
    expect(feed.controls()[0]).toMatchObject({ version: 1, mode: 'off', grants: [], controlled: [] });

    const bearer = await s.grant();
    const granted = await feed.next((frame) => frame.grants.length === 1, 'a frame with the grant');
    expect(granted).toMatchObject({ mode: 'on', grants: [{ label: 'script' }] });
    expect(granted.version).toBeGreaterThan(1);

    const spawned = await s.agent(bearer, 'controlSpawn');
    expect(spawned.status, spawned.body).toBe(200);
    await feed.next((frame) => frame.controlled.length === 1, 'a frame with the child');

    expect((await s.human('controlPause')).status).toBe(200);
    await feed.next((frame) => frame.mode === 'paused' && frame.grants.length === 0, 'the frame of the pause');

    const versions = feed.controls().map((frame) => frame.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
    // the bearer was in the answer to the person and nowhere else
    expect(feed.raw()).not.toContain(bearer);
    expect(feed.raw()).not.toContain('cawg_');
  });

  it('puts changes that come together into one frame', async () => {
    const s = await startControlStack();
    await s.grant();
    const feed = await openFeed(s);
    await waitFor(() => feed.controls().length === 1, { what: 'the opening frames' });
    const id = feed.controls()[0]?.grants[0]?.id ?? '';
    // two changes in one turn of the event loop
    s.plane.revoke(id);
    s.plane.pause();
    await feed.next((frame) => frame.mode === 'paused', 'the frame of both changes');
    expect(feed.controls().map((frame) => [frame.version, frame.mode, frame.grants.length])).toEqual([
      [1, 'on', 1],
      [2, 'paused', 0],
    ]);
  });
});
