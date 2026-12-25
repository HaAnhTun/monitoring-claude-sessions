// The list of a data panel: per row the primary text with its badge, then the secondary text and the meta. A slot without a
// value is left out, except the primary one, which shows that there is none.
import { CellView } from './Cell.tsx';
import type { Cell, ViewModel } from './view-model.ts';

export type ListModel = Extract<ViewModel, { kind: 'list' }>;

export interface ListViewProps {
  readonly model: ListModel;
  readonly label: string;
  readonly onOpen: (id: string) => void;
}

const shown = (cell: Cell | null): cell is Cell => cell !== null && cell.kind !== 'none';

export function ListView({ model, label, onOpen }: ListViewProps) {
  return (
    <ul className="dp-list" aria-label={label}>
      {model.rows.map(({ key, primary, secondary, meta, badge }) => (
        <li key={key} className="dp-list__row">
          <div className="dp-list__line">
            <CellView cell={primary} onOpen={onOpen} />
            {shown(badge) ? <CellView cell={badge} onOpen={onOpen} /> : null}
          </div>
          {shown(secondary) || shown(meta) ? (
            <div className="dp-list__line muted">
              <span>{shown(secondary) ? <CellView cell={secondary} onOpen={onOpen} /> : null}</span>
              {shown(meta) ? <CellView cell={meta} onOpen={onOpen} /> : null}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
