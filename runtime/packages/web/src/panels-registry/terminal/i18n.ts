// The words of the terminal panel, English and Vietnamese. The pane itself speaks the words of the Workspace page.
export const messages = {
  en: {
    smallTitle: 'Too small for a terminal',
    smallBody: 'Make this panel at least {width} by {height} pixels to show the terminal. The session keeps running.',
    unboundTitle: 'Slot {slot} has no session',
    unboundBody: 'No session is bound to this slot.',
  },
  vi: {
    smallTitle: 'Quá nhỏ để hiện terminal',
    smallBody:
      'Hãy kéo panel này rộng ít nhất {width} và cao ít nhất {height} điểm ảnh để hiện terminal. Phiên vẫn chạy.',
    unboundTitle: 'Ô {slot} chưa có phiên',
    unboundBody: 'Chưa có phiên nào được gắn vào ô này.',
  },
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Terminal', vi: 'Terminal' },
  description: {
    en: 'A live claude terminal. It follows the selected session or shows the session of a named slot, bound at run time.',
    vi: 'Terminal claude đang chạy. Nó theo phiên đang chọn hoặc hiện phiên của một ô có tên, được gắn khi chạy.',
  },
  bind: { en: 'Session shown', vi: 'Phiên được hiện' },
  bindSelected: { en: 'The selected session', vi: 'Phiên đang chọn' },
  bindSlot: { en: 'A named slot', vi: 'Một ô có tên' },
  slot: { en: 'Slot name', vi: 'Tên ô' },
} as const;
