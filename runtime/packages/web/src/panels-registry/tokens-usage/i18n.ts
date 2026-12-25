// The words of the token usage panel, English and Vietnamese: the heading of the states that have no chart yet, and the note
// of a monitor that has the trend switched off. The charts speak the words of the Analytics page.
export const messages = {
  en: {
    title: 'Usage over time',
    off: 'The usage trend is switched off for this monitor.',
  },
  vi: {
    title: 'Mức sử dụng theo thời gian',
    off: 'Monitor này đã tắt biểu đồ xu hướng sử dụng.',
  },
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Token usage', vi: 'Lượng token sử dụng' },
  description: {
    en: 'Charts of the token use over time: output, input, cache write and cache read, by hour for one day and by day for longer.',
    vi: 'Biểu đồ lượng token theo thời gian: đầu ra, đầu vào, ghi cache và đọc cache; theo giờ cho một ngày, theo ngày cho khoảng dài hơn.',
  },
  range: { en: 'Time range', vi: 'Khoảng thời gian' },
} as const;
