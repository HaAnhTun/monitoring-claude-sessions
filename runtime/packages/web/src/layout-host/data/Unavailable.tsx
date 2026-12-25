// What stands where a data panel has nothing it may show: a query its source refuses, or a monitor without the route. The
// frame of the panel keeps the status line, so this is not a second live region.
import { EmptyState } from '../../components/EmptyState.tsx';
import { messages } from '../../panels-registry/data/i18n.ts';
import { useScopedT } from '../scoped-i18n.ts';

const WORDS = { refused: 'unavailable.refused', route: 'unavailable.route' } as const;

export function Unavailable({ reason }: { reason: keyof typeof WORDS }) {
  const t = useScopedT(messages);
  return (
    <EmptyState icon="alert" title={t('unavailable.title')} announce={false}>
      <p>{t(WORDS[reason])}</p>
    </EmptyState>
  );
}
