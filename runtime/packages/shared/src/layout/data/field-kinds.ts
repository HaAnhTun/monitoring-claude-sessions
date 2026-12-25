// The kinds of a readable field and the ways a cell can draw one (ADR 0131). Both lists are closed.

export const FIELD_KINDS = [
  /** Free text that may carry words of a prompt. */
  'text',
  'string',
  'id',
  'int',
  'number',
  'ms',
  'bytes',
  'tokens',
  /** 0 to 100. */
  'pct',
  'iso',
  'bool',
  'enum',
  /** The lifecycle state of a session or agent. */
  'state',
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export const DATA_RENDERS = [
  'text',
  'number',
  'tokens',
  'duration',
  'bytes',
  'percent',
  'relative-time',
  'time',
  'state',
  'badge',
] as const;
export type DataRender = (typeof DATA_RENDERS)[number];

const RENDER_KINDS: Readonly<Record<DataRender, readonly FieldKind[]>> = {
  text: ['text', 'string', 'id', 'enum'],
  number: ['int', 'number', 'tokens', 'ms', 'bytes', 'pct'],
  tokens: ['tokens', 'int'],
  duration: ['ms'],
  bytes: ['bytes', 'int'],
  percent: ['pct', 'number'],
  'relative-time': ['iso'],
  time: ['iso'],
  state: ['state'],
  badge: ['enum', 'string', 'bool'],
};

export function renderAccepts(render: DataRender, kind: FieldKind): boolean {
  return RENDER_KINDS[render].includes(kind);
}
