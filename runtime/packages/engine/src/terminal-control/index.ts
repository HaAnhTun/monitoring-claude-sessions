// Agent control of the engine (ADR 0116 to 0118), as the server and the engine entry see it: the plane, its two ports and the
// refusal it throws. The stores, the watcher, the encoder and the prompt sequence stay inside this folder.
export { AUDIT_FILE } from './audit.ts';
export { INTERRUPT_SPACING_MS, SPAWN_READY_MS, createControlPlane } from './control-service.ts';
export type { ControlAgent, ControlPlane, ControlPlaneDeps, ControlWhoami, PlaneTerminals } from './control-service.ts';
export { CONTROL_REFUSAL_CODES, ControlError } from './errors.ts';
export type { ControlErrorDetail, ControlRefusalCode } from './errors.ts';
export { createFolderPort } from './folder-scope.ts';
export type { FolderPort, FolderRealpath } from './folder-scope.ts';
export type { GrantPrincipal, GrantVerdict } from './grants.ts';
export type { StartedBy } from './lineage.ts';
export { createMonitorAdapter, createRegistryStatusProbe } from './monitor-adapter.ts';
export type { RegistryStatusProbe } from './monitor-adapter.ts';
export type { MonitorPort, MonitorSession, MonitorWindow } from './monitor-port.ts';
