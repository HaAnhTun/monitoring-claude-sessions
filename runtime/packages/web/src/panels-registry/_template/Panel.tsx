// The body of a `frame` panel: the host draws the card, the heading and the status line. Text comes from ./i18n.ts, and state
// that must survive a tab switch goes through `host.usePanelState`.
import { Button } from '../../components/Button.tsx';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import type { PanelProps } from '../types.ts';
import { messages } from './i18n.ts';

export interface TemplateConfig {
  readonly rows: number;
}

export default function TemplatePanel({ config, host }: PanelProps<TemplateConfig>) {
  const t = useScopedT(messages);
  const [added, setAdded] = host.usePanelState('added', 0);
  return (
    <div>
      <p>{t('rows', { count: config.rows + added })}</p>
      <Button
        onClick={() => {
          setAdded(added + 1);
        }}
      >
        {t('add')}
      </Button>
    </div>
  );
}
