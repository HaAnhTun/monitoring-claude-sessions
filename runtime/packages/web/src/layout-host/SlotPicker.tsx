// The picker of an empty slot: a menu of the live sessions that no slot holds. It only says which one was chosen; it starts
// no session and writes nothing itself. A name is shown as text.
import { Menu, MenuItem } from '../components/Menu.tsx';
import { messages } from './i18n.ts';
import { useScopedT } from './scoped-i18n.ts';

export interface SlotPickerProps {
  /** The names of the sessions that may be chosen. */
  sessions: readonly string[];
  onPick: (session: string) => void;
}

export function SlotPicker({ sessions, onPick }: SlotPickerProps) {
  const t = useScopedT(messages);
  if (sessions.length === 0) return <p>{t('slot.none')}</p>;
  return (
    <Menu label={t('slot.pick')} icon="terminal" align="start">
      {sessions.map((name) => (
        <MenuItem
          key={name}
          onSelect={() => {
            onPick(name);
          }}
        >
          {name}
        </MenuItem>
      ))}
    </Menu>
  );
}
