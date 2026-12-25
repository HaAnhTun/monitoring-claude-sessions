// The figures of a data panel as terms and values. A figure that the server has more rows for says "at least".
import { messages } from '../../panels-registry/data/i18n.ts';
import { useScopedT } from '../scoped-i18n.ts';
import { CellView } from './Cell.tsx';
import type { ViewModel } from './view-model.ts';

export type StatsModel = Extract<ViewModel, { kind: 'stats' }>;

export interface StatsViewProps {
  readonly model: StatsModel;
  readonly onOpen: (id: string) => void;
}

export function StatsView({ model, onOpen }: StatsViewProps) {
  const t = useScopedT(messages);
  return (
    <dl className="dp-stats">
      {model.tiles.map((tile, index) => (
        // the tiles of one panel never change their order, and two may carry the same label
        <div key={index} className="dp-stat">
          <dt>
            <bdi>{tile.label}</bdi>
          </dt>
          <dd>
            {tile.atLeast ? <span className="dp-note muted">{t('stat.atLeast')} </span> : null}
            <CellView cell={tile.cell} onOpen={onOpen} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
