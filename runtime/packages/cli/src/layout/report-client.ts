// The two reads the command line makes of a running app (ADR 0129): `GET /layout` and `GET /layout/report`, both of the
// `reader` tier, so the control token goes with them as a Bearer value and nothing else does. The address is loopback only
// (`httpGetWithHeaders` refuses any other) and the answer must carry the id of this instance, so that a port that another
// process took over is not believed. The token is never printed, logged or returned.
import {
  createControlTokenSource,
  httpGetWithHeaders,
  isLoopbackBase,
  probeInstance,
  readInstanceFile,
  workspacePath,
  type ControlTokenSource,
  type ProbeResult,
  type WorkspaceRef,
} from '@mcs/engine';
import { layoutRoutes, routeUrl } from '@mcs/shared';
import {
  LayoutGetResponseSchema,
  ReportGetResponseSchema,
  type LayoutGetResponse,
  type ReportGetResponse,
} from '@mcs/shared/layout';

const TIMEOUT_MS = 10_000;

export interface LayoutServerDeps {
  readonly probe?: (
    ws: WorkspaceRef,
    o: { readonly runtimeDir: string },
  ) => Promise<Pick<ProbeResult, 'state' | 'url'>>;
  readonly httpGet?: typeof httpGetWithHeaders;
  readonly token?: ControlTokenSource;
  readonly instanceId?: (ws: WorkspaceRef) => Promise<string | null>;
}

export type ServerRead<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: 'unreachable' | 'refused' | 'bad_answer' };

export interface LayoutServer {
  /** `http://127.0.0.1:<port>`. */
  readonly url: string;
  layout(): Promise<ServerRead<LayoutGetResponse>>;
  /** With `hash`, only the reports of that layout. */
  report(hash?: string): Promise<ServerRead<ReportGetResponse>>;
}

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

const instanceIdOf = async (ws: WorkspaceRef): Promise<string | null> =>
  (await readInstanceFile(ws))?.instanceId ?? null;

function jsonOf(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** The app of `ws`, or `null` when it does not run. Reads only. */
export async function connectLayoutServer(
  ws: WorkspaceRef,
  runtimeDir: string,
  deps: LayoutServerDeps = {},
): Promise<LayoutServer | null> {
  const instanceId = await (deps.instanceId ?? instanceIdOf)(ws);
  if (instanceId === null) return null;
  const probe = await (deps.probe ?? probeInstance)(ws, { runtimeDir });
  if (probe.state !== 'running' || probe.url === null || !isLoopbackBase(probe.url)) return null;
  const base = probe.url;
  const token = deps.token ?? createControlTokenSource(workspacePath(ws, 'run', 'control.token'));
  const get = deps.httpGet ?? httpGetWithHeaders;

  async function read<T>(path: string, schema: Schema<T>): Promise<ServerRead<T>> {
    const bearer = await token();
    const attempt = await get(`${base}${path}`, { timeoutMs: TIMEOUT_MS, ...(bearer === null ? {} : { bearer }) });
    if (!attempt.ok) return { ok: false, reason: 'unreachable' };
    const { status, headers, body } = attempt.reply;
    // another instance owns the port now: nothing of its answer is used
    if (headers['x-mcs-instance'] !== instanceId) return { ok: false, reason: 'bad_answer' };
    if (status !== 200) return { ok: false, reason: 'refused' };
    const parsed = schema.safeParse(jsonOf(body));
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: 'bad_answer' };
  }

  return {
    url: base,
    layout: () => read(routeUrl(layoutRoutes.layoutGet), LayoutGetResponseSchema),
    report: (hash) =>
      read(
        routeUrl(layoutRoutes.layoutReportGet, { query: hash === undefined ? {} : { hash } }),
        ReportGetResponseSchema,
      ),
  };
}
