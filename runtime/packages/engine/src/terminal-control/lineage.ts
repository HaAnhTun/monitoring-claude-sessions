// Which grant started which session (design 5.12, ADR 0116). The grant store knows its children only while the grant lives,
// and a session that a grant started keeps running after it: this record stays until the session ends, so that the audit of
// what a person does with it can still name the grant. A child never gets a grant of its own. Memory only.

export interface StartedBy {
  readonly grantId: string;
  /** The label of the grant, as the person wrote it. */
  readonly label: string;
}

export interface Lineage {
  record(name: string, by: StartedBy): void;
  /** Null for a session that a person started. */
  startedBy(name: string): StartedBy | null;
  /** The session ended. */
  forget(name: string): void;
}

export function createLineage(): Lineage {
  const started = new Map<string, StartedBy>();
  return {
    record(name, { grantId, label }) {
      started.set(name, { grantId, label });
    },
    startedBy: (name) => started.get(name) ?? null,
    forget(name) {
      started.delete(name);
    },
  };
}
