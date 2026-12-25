// The way to start a session in a layout that shows no project list (ADR 0126): the same flow as "Other folder" of the list.
import { Button } from '../components/Button.tsx';
import { messages } from './i18n.ts';
import { useScopedT } from './scoped-i18n.ts';

export function NewSessionControl({ onStart }: { onStart: () => void }) {
  const t = useScopedT(messages);
  return (
    <Button variant="primary" onClick={onStart}>
      {t('newSession')}
    </Button>
  );
}
