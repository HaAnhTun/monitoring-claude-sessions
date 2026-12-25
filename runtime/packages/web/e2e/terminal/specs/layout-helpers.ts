// Helpers of the layout scenarios (`layout-host.spec.ts`, ADR 0126): the layout routes as a signed-in browser calls them, the
// terminal sockets and resize frames a page sends, and the wait for a layout to be drawn. Nothing here reads the screen.
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, type Page } from '@playwright/test';

import type { LayoutOp } from '@mcs/shared/layout';

import type { TerminalApp } from '../fixture.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const api = async (app: TerminalApp) => app.instance.api(await app.instance.cookie());

/** Turns customization on: the page draws the applied layout of the server from then on. */
export async function enableCustomization(app: TerminalApp): Promise<void> {
  const reply = await (await api(app)).post('/api/v3/layout/settings', { enabled: true });
  expect(reply.status, 'turning customization on').toBe(200);
}

/** The hash and revision of the applied layout. */
export async function appliedLayout(app: TerminalApp): Promise<{ hash: string; revision: number }> {
  const reply = await (await api(app)).get('/api/v3/layout');
  const body = reply.json;
  if (!isRecord(body) || typeof body['hash'] !== 'string' || typeof body['revision'] !== 'number') {
    throw new Error(`the layout route answered ${String(reply.status)} without a layout`);
  }
  return { hash: body['hash'], revision: body['revision'] };
}

/** Applies a gesture as a browser does; answers the revision that the page has to draw. */
export async function applyLayout(app: TerminalApp, ops: readonly LayoutOp[]): Promise<number> {
  const { hash } = await appliedLayout(app);
  const reply = await (await api(app)).post('/api/v3/layout/ops', { baseHash: hash, ops });
  const code =
    isRecord(reply.json) && isRecord(reply.json['error']) ? String(reply.json['error']['code']) : 'no error code';
  expect(reply.status, `the layout route refused the operations (${code})`).toBe(200);
  return (await appliedLayout(app)).revision;
}

export interface TerminalTraffic {
  /** Terminal sockets that are open now. */
  open(): number;
  /** The resize messages the page sent, in order. */
  resizes(): readonly { cols: number; rows: number }[];
}

const SOCKET_PATH = /\/api\/v3\/terminal\/sessions\/[^/]+\/socket$/;

/** Counts the terminal sockets of `page` and the sizes it sends through them. Call it before the page loads. */
export function watchTerminalTraffic(page: Page): TerminalTraffic {
  let open = 0;
  const resizes: { cols: number; rows: number }[] = [];
  page.on('websocket', (socket) => {
    if (!SOCKET_PATH.test(new URL(socket.url()).pathname)) return;
    open += 1;
    socket.on('close', () => {
      open -= 1;
    });
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const message: unknown = JSON.parse(payload);
      if (!isRecord(message) || message['type'] !== 'resize') return;
      resizes.push({ cols: Number(message['cols']), rows: Number(message['rows']) });
    });
  });
  return { open: () => open, resizes: () => resizes };
}

/** Asks for the layout at once, as a return to the tab does, and waits for the answer of `revision`. */
export async function awaitLayout(page: Page, revision: number): Promise<void> {
  const answered = page.waitForResponse(async (response) => {
    if (!response.url().endsWith('/api/v3/layout') || response.status() !== 200) return false;
    const body: unknown = await response.json().catch(() => null);
    return isRecord(body) && typeof body['revision'] === 'number' && body['revision'] >= revision;
  });
  await page.evaluate('window.dispatchEvent(new Event("visibilitychange"))');
  await answered;
}

/** The panel instances in the order the page draws them. */
export async function drawnPanels(page: Page): Promise<string[]> {
  const boxes = await page.locator('[data-instance]').all();
  return Promise.all(boxes.map(async (box) => (await box.getAttribute('data-instance')) ?? ''));
}

/** The dynamic entries of the built web app for the panel folders, as the manifest of the build lists them. */
export function panelChunks(): string[] {
  const manifest = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'dist', '.vite', 'manifest.json'), 'utf8'),
  ) as Record<string, { isDynamicEntry?: boolean }>;
  return Object.entries(manifest)
    .filter(([key, chunk]) => chunk.isDynamicEntry === true && /^src\/panels-registry\/[^/]+\/Panel\.tsx$/.test(key))
    .map(([key]) => key.split('/')[2] ?? '')
    .sort();
}
