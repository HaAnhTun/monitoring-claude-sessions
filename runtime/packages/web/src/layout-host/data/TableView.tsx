// The table of a data panel: a real table with a hidden caption, in a region that the keyboard can scroll. On a narrow panel
// each row is a card: the first column names it and the others are terms and values.
import type { ReactNode } from 'react';

import { CellView } from './Cell.tsx';
import type { Cell, ViewModel } from './view-model.ts';

export type TableModel = Extract<ViewModel, { kind: 'table' }>;

export interface TableViewProps {
  readonly model: TableModel;
  readonly caption: string;
  readonly compact: boolean;
  readonly onOpen: (id: string) => void;
}

const NUMERIC: ReadonlySet<Cell['kind']> = new Set(['num', 'tok', 'dur', 'bytes', 'pct']);

function Cards({ model, caption, onOpen }: Omit<TableViewProps, 'compact'>) {
  return (
    <ul className="dp-cards" aria-label={caption}>
      {model.rows.map((row) => {
        const [head, ...rest] = row.cells;
        return (
          <li key={row.key} className="dp-card">
            {head === undefined ? null : (
              <div className="dp-card__title">
                <CellView cell={head} onOpen={onOpen} />
              </div>
            )}
            {rest.length === 0 ? null : (
              <dl className="dp-card__fields">
                {rest.map((cell, index) => (
                  // the columns of one panel never change their order
                  <div key={index} className="dp-card__field">
                    <dt>
                      <bdi>{model.columns[index + 1]}</bdi>
                    </dt>
                    <dd>
                      <CellView cell={cell} onOpen={onOpen} />
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * What a view of a data panel stands in: it takes focus, so the keyboard can scroll a view that is taller or wider than its
 * panel, whether or not a row of it has something to press.
 */
export function ScrollRegion({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div
      className="dp-scroll"
      role="region"
      aria-label={label}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region must take focus so that a keyboard user can scroll it
      tabIndex={0}
    >
      {children}
    </div>
  );
}

export function TableView({ model, caption, compact, onOpen }: TableViewProps) {
  if (compact) {
    return (
      <ScrollRegion label={caption}>
        <Cards model={model} caption={caption} onOpen={onOpen} />
      </ScrollRegion>
    );
  }
  // a column of figures is set to the end, its heading with it
  const classes = model.columns.map((_title, index) =>
    model.rows.some((row) => NUMERIC.has(row.cells[index]?.kind ?? 'none')) ? 'is-num is-end' : undefined,
  );
  return (
    <ScrollRegion label={caption}>
      <table className="data-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {model.columns.map((title, index) => (
              <th key={index} scope="col" className={classes[index]}>
                <bdi>{title}</bdi>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, index) => (
                <td key={index} className={classes[index]}>
                  <CellView cell={cell} onOpen={onOpen} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}
