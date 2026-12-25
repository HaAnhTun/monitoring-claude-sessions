// The words of the data panel and of its views, English and Vietnamese. What the panel shows of its source and of its config
// (titles, labels, the empty text, values) is not here: it is data.
export const messages = {
  en: {
    provenance: 'Data panel from the layout. Reads {source}.',
    loading: 'Loading',
    empty: 'Nothing to show',
    truncated: 'Showing the first {count, plural, one {# row} other {# rows}}. There are more.',
    'truncated.stats': 'The figures count only the rows that were fetched. There are more.',
    'table.caption': '{source} table, panel {id}',
    'list.caption': '{source} list, panel {id}',
    'stats.caption': '{source} figures, panel {id}',
    'link.openSession': 'Open session',
    'value.yes': 'Yes',
    'value.no': 'No',
    'value.ms': '{value} ms',
    'stat.atLeast': 'At least',
    'unavailable.title': 'Data not available',
    'unavailable.refused': 'The settings ask for something this source does not allow. Nothing was requested.',
    'unavailable.route': 'This monitor does not serve this source.',
  },
  vi: {
    provenance: 'Panel dữ liệu do bố cục tạo ra. Nguồn đọc: {source}.',
    loading: 'Đang tải',
    empty: 'Không có gì để hiển thị',
    truncated: 'Đang hiện {count, plural, other {# hàng}} đầu tiên. Còn nữa.',
    'truncated.stats': 'Số liệu chỉ tính trên các hàng đã tải. Còn nữa.',
    'table.caption': 'Bảng {source}, panel {id}',
    'list.caption': 'Danh sách {source}, panel {id}',
    'stats.caption': 'Số liệu {source}, panel {id}',
    'link.openSession': 'Mở phiên',
    'value.yes': 'Có',
    'value.no': 'Không',
    'value.ms': '{value} ms',
    'stat.atLeast': 'Ít nhất',
    'unavailable.title': 'Không có dữ liệu',
    'unavailable.refused': 'Cấu hình hỏi điều mà nguồn này không cho phép. Chưa có yêu cầu nào được gửi.',
    'unavailable.route': 'Monitor này không phục vụ nguồn dữ liệu đó.',
  },
} as const;

/** What the catalogue prints: `definition.ts` reads it, so each entry carries both languages. */
export const definitionText = {
  name: { en: 'Data panel', vi: 'Panel dữ liệu' },
  description: {
    en: 'A table, a list or figures over one data source of the monitor, set up in the layout.',
    vi: 'Bảng, danh sách hoặc số liệu từ một nguồn dữ liệu của monitor, khai báo trong bố cục.',
  },
} as const;
