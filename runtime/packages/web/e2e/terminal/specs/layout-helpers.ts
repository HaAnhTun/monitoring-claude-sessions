// Helpers of the layout scenarios (`layout-host.spec.ts`, ADR 0126, `layout-pipeline.spec.ts` and `layout-resize-slots.spec.ts`,
// ADR 0127): the layout routes as a signed-in browser calls them, the terminal sockets, resize frames and render reports a page
// sends, the wait for a layout to be drawn, and the files of the store as another program would write them. Nothing here reads
// the screen.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect, type Page } from '@playwright/test';

import {
  applyOps,
  BUILTIN_PANELS,
  catalogueFromDefinitions,
  diffLayouts,
  layoutHashInput,
  type LayoutDocument,
  type LayoutGetResponse,
  type LayoutOp,
  type RenderReport,
} from '@mcs/shared/layout';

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
  /** Terminal sockets the page has opened so far. */
  opened(): number;
  /** The resize messages the page sent, in order. */
  resizes(): readonly { cols: number; rows: number }[];
}

const SOCKET_PATH = /\/api\/v3\/terminal\/sessions\/[^/]+\/socket$/;

/** Counts the terminal sockets of `page` and the sizes it sends through them. Call it before the page loads. */
export function watchTerminalTraffic(page: Page): TerminalTraffic {
  let open = 0;
  let opened = 0;
  const resizes: { cols: number; rows: number }[] = [];
  page.on('websocket', (socket) => {
    if (!SOCKET_PATH.test(new URL(socket.url()).pathname)) return;
    open += 1;
    opened += 1;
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
  return { open: () => open, opened: () => opened, resizes: () => resizes };
}

const REPORT_PATH = '/api/v3/layout/report';

/** The render reports `page` sends, in order. Call it before the page loads. */
export function watchReports(page: Page): () => readonly RenderReport[] {
  const reports: RenderReport[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== REPORT_PATH) return;
    reports.push(request.postDataJSON() as RenderReport);
  });
  return () => reports;
}

/** The width in pixels that the document gives the first child of its root split, which the default layout holds the list in. */
export async function firstColumnPx(app: TerminalApp): Promise<number> {
  const { document } = await served(app);
  const size = document.root.type === 'split' ? document.root.children[0]?.size : undefined;
  if (size === undefined || !('px' in size)) throw new Error('the first column of the layout has no pixel width');
  return size.px;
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

// ---- the files of the store, as another program of the person would write them -------------------------------------------

const storeOf = (app: TerminalApp): string => path.join(app.instance.paths.instanceDir, 'customize');

const hashOf = (doc: LayoutDocument): string =>
  `sha256:${createHash('sha256').update(layoutHashInput(doc), 'utf8').digest('hex')}`;

async function served(app: TerminalApp): Promise<LayoutGetResponse> {
  const reply = await (await api(app)).get('/api/v3/layout');
  expect(reply.status, 'reading the layout').toBe(200);
  return reply.json as LayoutGetResponse;
}

function changed(doc: LayoutDocument, ops: readonly LayoutOp[]): LayoutDocument {
  const result = applyOps(doc, ops, catalogueFromDefinitions(BUILTIN_PANELS));
  if (!result.ok) throw new Error(`the operations were refused: ${result.findings.map((f) => f.code).join()}`);
  return result.doc;
}

const write = (file: string, value: unknown): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value)}\n`);
};

/** Stages a change of the served layout as an agent does: a proposal file of the store, which applies nothing. */
export async function proposeAsAgent(
  app: TerminalApp,
  id: string,
  ops: readonly LayoutOp[],
  request: string,
): Promise<void> {
  const { document, hash } = await served(app);
  const doc = changed(document, ops);
  const now = Date.now();
  write(path.join(storeOf(app), 'proposals', `${id}.json`), {
    schema: 'caw.proposal/1',
    id,
    status: 'pending',
    source: 'agent',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 3_600_000).toISOString(),
    base: { id: document.id, hash },
    ops,
    doc,
    candidateHash: hashOf(doc),
    request,
    assumptions: ['FIXTURE an assumption'],
    changes: diffLayouts(document, doc),
    permissions: [],
    findings: [],
    file: null,
  });
}

/** Writes a revision of its own and points `active.json` at it, as nothing but the store may. */
export async function editActivePointer(app: TerminalApp, ops: readonly LayoutOp[]): Promise<void> {
  const { document, seq } = await served(app);
  const doc = changed(document, ops);
  const hash = hashOf(doc);
  const next = seq + 1;
  const at = new Date().toISOString();
  const name = `${String(next).padStart(6, '0')}-${hash.slice('sha256:'.length, 'sha256:'.length + 8)}.json`;
  write(path.join(storeOf(app), 'history', name), {
    schema: 'caw.revision/1',
    seq: next,
    layout: doc.id,
    hash,
    kind: 'ops',
    by: 'ui',
    at,
    doc,
  });
  write(path.join(storeOf(app), 'active.json'), {
    schema: 'caw.active/1',
    layout: doc.id,
    hash,
    seq: next,
    appliedAt: at,
    by: 'ui',
  });
}

/** The bytes of the working copy of a layout. */
export function workingCopy(app: TerminalApp, id: string): string {
  return readFileSync(path.join(storeOf(app), 'layouts', `${id}.json`), 'utf8');
}
