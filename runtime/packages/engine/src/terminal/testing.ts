// The entry point `@mcs/engine/testing`: the scripted pseudo terminal, so that tests of the server (WebSocket, routes) and of
// the engine drive terminal sessions without ConPTY, and the fakes of the agent control plane (a monitor, live terminals,
// timers on a fake clock). No production entry imports this file; the bundle never contains it.
export { FAKE_KILLED_EXIT_CODE, FakePty, FakePtyBackend } from './fake-pty.ts';
export type { FakePtyBackendOptions, FakePtyOptions, FakeSpawn } from './fake-pty.ts';
export {
  FakeLinks,
  FakeMonitor,
  FakeTerminals,
  createFakeTimers,
  fakeAssessment,
} from '../terminal-control/testing.ts';
export type {
  AdvancingClock,
  FakeMonitorSession,
  FakeTerminalsOptions,
  FakeTimers,
} from '../terminal-control/testing.ts';
