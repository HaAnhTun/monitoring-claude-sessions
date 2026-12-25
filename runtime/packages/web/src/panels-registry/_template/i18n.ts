// The words of one panel, English and Vietnamese: the only file of the folder that writes text.
/** The body of the panel, read through `useScopedT(messages)`. */
export const messages = {
  en: { rows: '{count, plural, one {# row} other {# rows}}', add: 'Add a row' },
  vi: { rows: '{count, plural, other {# hàng}}', add: 'Thêm một hàng' },
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Template panel', vi: 'Panel mẫu' },
  description: {
    en: 'The starting point of a new panel: one number field and one local counter.',
    vi: 'Điểm bắt đầu của một panel mới: một trường số và một bộ đếm cục bộ.',
  },
  rows: { en: 'Rows', vi: 'Số hàng' },
} as const;
