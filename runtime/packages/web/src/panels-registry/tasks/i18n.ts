// The words of the tasks panel, English and Vietnamese. The board itself speaks the words of the Tasks page.
export const messages = {
  en: {},
  vi: {},
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. The names of the columns are
    those of the board; the test of the panel holds them equal. */
export const definitionText = {
  name: { en: 'Task board', vi: 'Bảng tác vụ' },
  description: {
    en: 'The work items in one column per state, with why each is there, its sessions and its token figures. The columns can be chosen.',
    vi: 'Các mục công việc theo cột trạng thái, kèm lý do xếp cột, các phiên và số token. Có thể chọn cột hiển thị.',
  },
  states: { en: 'Columns shown', vi: 'Cột hiển thị' },
  working: { en: 'Working', vi: 'Đang làm việc' },
  waiting: { en: 'Waiting', vi: 'Đang chờ' },
  completed: { en: 'Completed', vi: 'Hoàn tất' },
  failed: { en: 'Failed', vi: 'Thất bại' },
  stale: { en: 'Stale or needs investigation', vi: 'Lỗi thời hoặc cần kiểm tra' },
  unknown: { en: 'Unknown', vi: 'Không rõ' },
} as const;
