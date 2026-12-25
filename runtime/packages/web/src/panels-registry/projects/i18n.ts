// The words of the project list panel, English and Vietnamese. The list speaks the words of the Workspace page.
export const messages = {
  en: {},
  vi: {},
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Projects and sessions', vi: 'Dự án và phiên' },
  description: {
    en: 'The project folders with their running and recent sessions: select, start and resume a terminal session.',
    vi: 'Các thư mục dự án cùng những phiên đang chạy và gần đây: chọn, mở mới và mở lại phiên terminal.',
  },
} as const;
