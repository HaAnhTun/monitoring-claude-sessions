// The words of the health panel, English and Vietnamese. The cards speak the words of the Health section of Settings.
export const messages = {
  en: {},
  vi: {},
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Monitor health', vi: 'Sức khỏe của monitor' },
  description: {
    en: 'The health of the monitor itself: the connection of this browser, ingestion, the database, the server, open alerts and server errors.',
    vi: 'Sức khỏe của chính monitor: kết nối của trình duyệt, việc nhập dữ liệu, cơ sở dữ liệu, máy chủ, cảnh báo đang mở và lỗi máy chủ.',
  },
} as const;
