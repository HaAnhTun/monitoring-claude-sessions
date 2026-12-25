// One cell of a data view, drawn with what the design system has for its kind. Every string is a text node: the view model has
// cleaned and cut it, and `bdi` keeps its direction out of the words around it. A cell that opens a session is a button.
import { RelativeTime } from '../../components/RelativeTime.tsx';
import { StateBadge } from '../../components/StateBadge.tsx';
import { TagBadge } from '../../components/TagBadge.tsx';
import { useFormat } from '../../i18n/context.ts';
import { messages } from '../../panels-registry/data/i18n.ts';
import { Dash } from '../../panels/PanelFrame.tsx';
import { useScopedT } from '../scoped-i18n.ts';
import type { Cell } from './view-model.ts';

const MS_PER_SECOND = 1000;
const PERCENT = 100;

function Value({ cell }: { cell: Cell }) {
  const t = useScopedT(messages);
  const format = useFormat();
  switch (cell.kind) {
    case 'none':
      return <Dash />;
    case 'text':
      return <bdi>{cell.text}</bdi>;
    case 'badge':
      return (
        <TagBadge tone="neutral">
          <bdi>{cell.text}</bdi>
        </TagBadge>
      );
    case 'num':
      return format.number(cell.value, { maximumFractionDigits: 2 });
    case 'tok':
      return <span title={format.number(cell.value)}>{format.compact(cell.value)}</span>;
    case 'dur':
      // under a second the duration of the page reads "0 seconds"
      return cell.value < MS_PER_SECOND
        ? t('value.ms', { value: format.number(cell.value, { maximumFractionDigits: 0 }) })
        : format.duration(cell.value / MS_PER_SECOND);
    case 'bytes':
      return format.bytes(cell.value) || <Dash />;
    case 'pct':
      return format.percent(cell.value / PERCENT, Number.isInteger(cell.value) ? 0 : 1);
    case 'rel':
      return <RelativeTime iso={cell.iso} />;
    case 'time':
      return (
        <time dateTime={cell.iso} title={cell.iso}>
          {format.dateTime(cell.iso, { seconds: false })}
        </time>
      );
    case 'state':
      return <StateBadge state={cell.state} size="sm" />;
    case 'flag':
      return <TagBadge tone="neutral">{t(cell.value ? 'value.yes' : 'value.no')}</TagBadge>;
  }
}

export interface CellViewProps {
  readonly cell: Cell;
  /** Opens a session of this monitor; the id has passed the schema of a session id. */
  readonly onOpen: (id: string) => void;
}

export function CellView({ cell, onOpen }: CellViewProps) {
  const t = useScopedT(messages);
  const { session } = cell;
  if (session === undefined) return <Value cell={cell} />;
  return (
    <button
      type="button"
      className="dp-link"
      title={t('link.openSession')}
      onClick={() => {
        onOpen(session);
      }}
    >
      <Value cell={cell} />
    </button>
  );
}
