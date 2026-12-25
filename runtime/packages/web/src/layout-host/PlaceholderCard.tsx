// What stands where a panel cannot be shown: an unknown or unavailable type, or a config with errors. It has no button: the
// document is changed by the agent, and it keeps the config of the panel.
import type { Finding } from '@mcs/shared/layout';
import { useId } from 'react';

import { Disclosure } from '../components/Disclosure.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { CONFIG_FINDINGS_SHOWN } from './constants.ts';
import { messages } from './i18n.ts';
import type { InstanceState, PlaceholderDetail } from './resolve-instances.ts';
import { useScopedT, type ScopedT } from './scoped-i18n.ts';

/** The sentences without a placeholder: one per reason. */
type Reason = Exclude<Extract<keyof typeof messages.en, `placeholder.${string}`>, 'placeholder.panel'>;

const REASONS: Readonly<Record<PlaceholderDetail, Reason>> = {
  unknown_type: 'placeholder.unknownType',
  kind_task: 'placeholder.kindTask',
  terminal: 'placeholder.terminal',
  hooks: 'placeholder.hooks',
  disabled: 'placeholder.disabled',
  source_off: 'placeholder.sourceOff',
  requires: 'placeholder.requires',
};

/** The field and the code of the problem: names of the document and of the field vocabulary, not sentences. */
function Problems({ findings, t }: { findings: readonly Finding[]; t: ScopedT<typeof messages> }) {
  return (
    <ul>
      {findings.map((finding, index) => {
        const issue = finding.hint?.['issue'];
        const problem = typeof issue === 'string' ? issue : finding.code;
        const field = finding.path.slice(1);
        // the list of one document never changes its order, and two findings may read the same
        return <li key={index}>{field === '' ? problem : t('config.finding', { field, problem })}</li>;
      })}
    </ul>
  );
}

export function PlaceholderCard({ state }: { state: Exclude<InstanceState, { kind: 'ready' }> }) {
  const t = useScopedT(messages);
  const moreId = useId();
  const which = <p>{t('placeholder.panel', { id: state.id, type: state.use })}</p>;
  if (state.kind === 'placeholder') {
    return (
      <EmptyState headingLevel={2} icon="alert" title={t('placeholder.title')} announce={false}>
        <p>{t(REASONS[state.detail])}</p>
        {which}
      </EmptyState>
    );
  }
  const rest = state.findings.slice(CONFIG_FINDINGS_SHOWN);
  return (
    <EmptyState headingLevel={2} icon="alert" title={t('config.title')} announce={false}>
      {which}
      <Problems findings={state.findings.slice(0, CONFIG_FINDINGS_SHOWN)} t={t} />
      {rest.length === 0 ? null : (
        <Disclosure id={moreId} label={t('config.more', { count: rest.length })}>
          <Problems findings={rest} t={t} />
        </Disclosure>
      )}
    </EmptyState>
  );
}
