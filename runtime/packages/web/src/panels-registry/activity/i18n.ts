// The words of the activity panel, English and Vietnamese. The body is the activity feed, which brings its own text, so the
// panel has none.
export const messages = { en: {}, vi: {} } as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Recent activity', vi: 'Hoạt động gần đây' },
  description: {
    en: 'The newest events of the monitor, live: prompts, tool calls, subagents and errors, each with a link to its session.',
    vi: 'Các sự kiện mới nhất của trình giám sát, cập nhật trực tiếp: lời nhắc, lệnh gọi công cụ, subagent và lỗi, kèm liên kết tới phiên.',
  },
  onlyErrors: { en: 'Errors only', vi: 'Chỉ lỗi' },
  limit: { en: 'Rows', vi: 'Số dòng' },
} as const;
