// What the control plane reads of the rest of the engine, as narrow ports (ADR 0116): the monitor (the row of a session, its
// transcript window, a hint that something was committed), the links of the terminals and the live terminals. The adapter of
// the monitor wraps the query layer and `onCommitted`; the terminal service and the linker fit their ports as they are. Types
// and the default timers only: nothing here reads a database, a file or a terminal, so a test gives its own.
import type { SessionSummary, TokenUsage, TranscriptWindowResponse } from '@mcs/shared';

import type { TerminalLinker } from '../link/types.ts';
import type { TerminalService } from '../terminal/manager.ts';
import type { SessionTimers } from '../terminal/session.ts';
import type { TerminalSession } from '../terminal/types.ts';
import type { TranscriptWindowRequest } from '../transcript/window.ts';

/** What the plane reads of a monitored session: `SessionDetail` of the query layer satisfies it. */
export type MonitorSession = Pick<SessionSummary, 'state' | 'lastActivityAt' | 'toolCallCount'> & {
  /** Scope `total`: the main agent and its subagents. */
  readonly usageInclSubagents: Pick<TokenUsage, 'total' | 'lowerBound'>;
};

export type MonitorWindow = Pick<TranscriptWindowResponse, 'events' | 'from' | 'partial'>;

export interface MonitorPort {
  /** Null when the monitor has no row for the id. */
  session(sessionId: string): MonitorSession | null;
  /** Null when the monitor has no transcript it can read for the session. */
  window(query: TranscriptWindowRequest, signal: AbortSignal): Promise<MonitorWindow | null>;
  /** Called after the monitor committed something; returns the function that removes the listener. */
  onChange(listener: () => void): () => void;
}

export type LinkPort = Pick<TerminalLinker, 'link' | 'onChange'>;

/** The live terminals: a name the service does not answer for is not live. Names are never used twice in a service life. */
export interface TerminalPort {
  get(name: string): Pick<TerminalSession, 'info'> | undefined;
  onChange: TerminalService['onChange'];
}

export type ControlTimers = SessionTimers;

/** The timers of Node, unref'd: a wait alone never keeps the process alive. */
export const NODE_CONTROL_TIMERS: ControlTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms).unref(),
  clearTimeout: (handle) => {
    clearTimeout(handle);
  },
};
