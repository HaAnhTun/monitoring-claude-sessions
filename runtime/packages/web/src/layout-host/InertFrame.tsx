// What a preview draws in place of a panel that may act (`preview: 'inert'`, ADR 0124): its name and why it is a frame. Its
// module is never loaded, so nothing it holds is mounted.
import { EmptyState } from '../components/EmptyState.tsx';
import { messages } from './i18n.ts';
import { useScopedT } from './scoped-i18n.ts';

export function InertFrame({ title }: { title: string }) {
  const t = useScopedT(messages);
  return (
    <EmptyState headingLevel={2} title={title} announce={false}>
      <p>{t('inert.body')}</p>
    </EmptyState>
  );
}
