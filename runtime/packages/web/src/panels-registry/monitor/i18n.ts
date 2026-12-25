// The words of the monitor panel, English and Vietnamese. With the default states the section speaks the words of the
// Overview; the `other...` texts are for any other choice, for which "running now" would not be true.
export const messages = {
  en: {
    title: 'Running now',
    otherTitle: 'Sessions by state',
    otherLoading: 'Loading sessions',
    otherEmpty: 'No session is in the chosen states.',
    otherCaption: 'Sessions in the chosen states',
    otherViewAll: 'Open all sessions in these states',
  },
  vi: {
    title: 'Đang chạy',
    otherTitle: 'Phiên theo trạng thái',
    otherLoading: 'Đang tải phiên',
    otherEmpty: 'Không có phiên nào ở các trạng thái đã chọn.',
    otherCaption: 'Các phiên ở trạng thái đã chọn',
    otherViewAll: 'Mở tất cả phiên ở các trạng thái này',
  },
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Agent monitor', vi: 'Theo dõi agent' },
  description: {
    en: 'Table of the Claude sessions that are working or waiting, with state, last activity and token figures. Each row opens the session.',
    vi: 'Bảng các phiên Claude đang chạy hoặc đang chờ, kèm trạng thái, hoạt động gần nhất và số token. Mỗi dòng mở phiên đó.',
  },
  states: { en: 'States shown', vi: 'Trạng thái hiển thị' },
  limit: { en: 'Rows', vi: 'Số dòng' },
} as const;
