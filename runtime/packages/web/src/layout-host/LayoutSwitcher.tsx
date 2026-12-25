// The layout menu (ADR 0127): switch to another layout, undo the last change, reset a built-in layout and turn customization on
// or off. All of them are the person's own gestures in the browser; the command line has none. Switching or resetting never
// starts, stops or writes to a terminal session.
import { isBuiltinLayoutId, localize, type LayoutGetResponse } from '@mcs/shared/layout';
import { useState } from 'react';

import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Menu, MenuGroup, MenuItem, MenuRadio, MenuSeparator } from '../components/Menu.tsx';
import { useLayoutList } from '../data/hooks/useServerLayout.ts';
import { useI18n } from '../i18n/context.ts';
import { messages } from './i18n.ts';
import { useScopedT } from './scoped-i18n.ts';

export interface LayoutSwitcherProps {
  readonly snapshot: LayoutGetResponse;
  readonly onSwitch: (id: string) => void;
  readonly onUndo: () => void;
  readonly onReset: (id: string) => void;
  readonly onEnabled: (enabled: boolean) => void;
}

export function LayoutSwitcher({ snapshot, onSwitch, onUndo, onReset, onEnabled }: LayoutSwitcherProps) {
  const t = useScopedT(messages);
  const { locale } = useI18n();
  const { enabled, canUndo, document } = snapshot;
  const [resetting, setResetting] = useState(false);
  // the built-in ones first; a file that cannot be used is not offered
  const layouts = (useLayoutList(enabled).data?.layouts ?? [])
    .filter((entry) => entry.state === 'ok')
    .sort((a, b) => Number(b.builtin) - Number(a.builtin));
  // not from the list: a built-in whose file is broken is not in it, and reset is the way back from that
  const builtin = isBuiltinLayoutId(document.id);

  return (
    <>
      <Menu icon="columns" label={t('switcher.menu')}>
        {enabled ? (
          <>
            <MenuGroup label={t('switcher.group')}>
              {layouts.map((entry) => (
                <MenuRadio
                  key={entry.id}
                  checked={entry.active}
                  onSelect={() => {
                    if (!entry.active) onSwitch(entry.id);
                  }}
                >
                  {entry.title === null ? entry.id : localize(entry.title, locale)}
                </MenuRadio>
              ))}
            </MenuGroup>
            <MenuSeparator />
            {canUndo ? <MenuItem onSelect={onUndo}>{t('switcher.undo')}</MenuItem> : null}
            {builtin ? (
              <MenuItem
                onSelect={() => {
                  setResetting(true);
                }}
              >
                {t('switcher.reset')}
              </MenuItem>
            ) : null}
          </>
        ) : null}
        <MenuItem
          onSelect={() => {
            onEnabled(!enabled);
          }}
        >
          {t(enabled ? 'switcher.disable' : 'switcher.enable')}
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={resetting}
        title={t('reset.title')}
        confirmLabel={t('reset.confirm')}
        cancelLabel={t('reset.cancel')}
        tone="danger"
        onConfirm={() => {
          setResetting(false);
          onReset(document.id);
        }}
        onCancel={() => {
          setResetting(false);
        }}
      >
        <p>{t('reset.body')}</p>
      </ConfirmDialog>
    </>
  );
}
