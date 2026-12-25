// The words of the errors panel, English and Vietnamese: what stands in the card before the list is there.
export const messages = {
  en: { title: 'Recent errors', loading: 'Loading recent errors' },
  vi: { title: 'Lỗi gần đây', loading: 'Đang tải lỗi gần đây' },
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Recent errors', vi: 'Lỗi gần đây' },
  description: {
    en: 'The newest errors of the monitored sessions, each with a link to its session.',
    vi: 'Các lỗi mới nhất của những phiên đang được theo dõi, mỗi lỗi kèm liên kết tới phiên.',
  },
  limit: { en: 'Rows', vi: 'Số dòng' },
} as const;
