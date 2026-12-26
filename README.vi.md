# Claude Agent Workspace

[English](README.md)

Claude Agent Workspace (CAW) là một ứng dụng web chạy cục bộ cho Claude Code trên máy của một người: mỗi phiên bạn mở trong đó
có một terminal `claude` thật, kèm monitor chỉ đọc cho mọi phiên Claude Code trên máy, hiển thị trên một trang phục vụ từ
`127.0.0.1`. Terminal chỉ chạy trên Windows; phần monitor chạy được cả trên Linux và macOS. Đây là công cụ kế nhiệm của
Session monitor ([nâng cấp](#nâng-cấp-từ-session-monitor)).

Monitor đọc các file transcript mà Claude Code ghi ngay trong lúc chạy và giữ một cơ sở dữ liệu metadata nhỏ. Nó không bao giờ
khởi động, dừng hay thay đổi một phiên; chỉ terminal mới tác động, và chỉ trên các phiên do chính ứng dụng khởi động. Skill
của Claude Code, plugin, MCP server và hook đều là phần tích hợp tùy chọn: ứng dụng không cần cái nào trong số đó.

## Ảnh màn hình

Ảnh chụp một monitor task trên dữ liệu demo tự đặt ra: mọi phiên, nhãn và con số trong ảnh đều là giả.

![Trang Tổng quan: số phiên đang làm việc, phiên cần chú ý, phiên đang chạy và các panel của task](docs/images/overview-vi.png)

Trang Tổng quan: số phiên đang làm việc, phiên cần chú ý, phiên đang chạy và các panel của task.

![Danh sách phiên trong giao diện tối, mỗi phiên có trạng thái và cách biết trạng thái đó](docs/images/sessions-dark.png)

Danh sách phiên trong giao diện tối (ảnh dùng giao diện tiếng Anh). Nhãn viền đứt là trạng thái được suy ra, không phải quan
sát trực tiếp.

![Trang chi tiết phiên với trạng thái, token, lỗi và transcript](docs/images/session-transcript.png)

Một phiên: trạng thái, token, lỗi và transcript, được đọc từ file khi bạn mở trang (ảnh dùng giao diện tiếng Anh).

## Công cụ làm được gì

### Workspace: chạy phiên ngay trong trình duyệt

Mỗi người dùng có một ứng dụng. Ứng dụng liệt kê các dự án, các phiên của chúng kèm trạng thái, và khởi động `claude` trong
thư mục bạn chọn ("Phiên mới", hoặc "Thư mục khác..." cho thư mục chưa có trong danh sách). Đây là phần duy nhất có tác động,
và nó chỉ ghi vào và kết thúc những tiến trình do chính nó khởi động. Terminal chạy trên Windows (x64; bản arm64 đã build nhưng
chưa được kiểm thử).

- **Terminal.** Đóng tab trình duyệt thì phiên vẫn chạy; mở lại ứng dụng sẽ phát lại phần cuối của đầu ra (mặc định 1 MiB).
  "Dừng phiên" hỏi lại trước khi kết thúc. Một phiên đang được theo dõi có thể được tiếp tục (resume) trong terminal của ứng
  dụng, hoặc mở bằng Windows Terminal.
- **Chú ý.** Dải "Cần bạn", số đếm trên tiêu đề tab, chấm trên biểu tượng tab và, nếu bạn bật, thông báo của hệ điều hành với
  nội dung cố định cho biết phiên nào đang bị chặn, lỗi hay đã xong ([docs/attention.md](docs/attention.md), tiếng Anh).
- **Script.** `events` in ra các thay đổi của phiên, còn `wait` chờ đến khi một phiên cần bạn, hết lượt hoặc được chứng minh
  là đã hoàn thành. Cả hai chỉ đọc ([docs/watching.md](docs/watching.md), tiếng Anh).
- **Gõ phím.** Shift+Enter xuống dòng mà không gửi prompt
  ([ADR 0110](docs/decisions/0110-terminal-input-contract.md) ghi phần còn phải xác nhận bằng tay), và sao chép, dán dùng được
  trên bố cục bàn phím không phải chữ Latin.
- **Môi trường.** Phiên không thừa hưởng danh tính của terminal đã khởi động ứng dụng. Phiên nhận `CAW_ENV` và `CAW_TERMINAL`,
  chỉ là gợi ý cho công cụ, không bao giờ là quyền. Ứng dụng từ chối khởi động từ terminal chạy với quyền Administrator.
- **Khôi phục.** Sau khi dừng, khởi động lại ứng dụng hoặc khởi động lại máy, ứng dụng liệt kê các cuộc trò chuyện đang mở và
  đề nghị tiếp tục chúng. Không có gì tự chạy ([docs/session-restore.md](docs/session-restore.md), tiếng Anh).
- **Điều khiển bằng tác tử.** Luôn tắt khi khởi động. Khi bạn bật lên và tạo một grant (quyền cấp), một script hoặc một phiên
  có thể dùng `term` để mở, gửi prompt và chờ các phiên khác, trong hạn mức và có nhật ký kiểm tra. Nó không bảo vệ một phiên
  trước một tác tử bị chèn prompt đang chạy trong terminal của ứng dụng
  ([docs/agent-control.md](docs/agent-control.md), tiếng Anh).

### Bố cục

Trang Workspace vẽ theo một bố cục (layout): panel nào đứng ở đâu và với cài đặt nào. Tùy chỉnh bố cục mặc định tắt cho đến
khi bạn bật trong menu **Bố cục**; khi đó kích thước bạn chỉnh được lưu lại, bạn có thể chuyển bố cục và hoàn tác, còn một
agent có thể đề xuất thay đổi để bạn xem trước, áp dụng hoặc từ chối. Không bố cục nào khởi động, dừng hay gõ vào terminal được
([docs/customization.md](docs/customization.md), tiếng Anh).

### Monitor

- **Phiên.** Phiên tương tác, lệnh `claude -p`, subagent và workflow, được đặt nhãn bằng `session_rules`, mỗi phiên có trạng
  thái kèm bằng chứng (quan sát trực tiếp hay suy ra, và độ chắc chắn). Một phiên im lặng không bao giờ bị coi là đã xong: chỉ
  bằng chứng bên ngoài (một daemon job đã kết thúc, hoặc một attempt đã kết thúc của chain log) mới xác nhận hoàn thành.
- **Token.** Khử trùng theo message id, cache đọc hiển thị riêng, có dấu "lower bound" và "partial"; theo phiên, model, ngày và
  công cụ, kèm ước tính chi phí.
- **Các trang.** Tổng quan, Phiên, Chi tiết phiên, Hoạt động, Tác vụ, Phân tích, Tìm kiếm trên mọi transcript và Cài đặt kèm
  trạng thái sức khỏe. Các trang cập nhật trực tiếp qua server-sent events và báo khi dữ liệu đã cũ.
- **Panel, cảnh báo, xuất dữ liệu.** Panel Git, máy, Docker, log, ledger và chain log, luật cảnh báo, `export` ra file
  `.ndjson` (mặc định chỉ metadata) và dọn dữ liệu cũ bằng `cleanup`.
- **Panel của riêng bạn.** Trang Workspace được bố trí theo một tài liệu mà bạn hoặc một tác tử có thể sửa; chỉ bạn mới áp
  dụng thay đổi, ngay trên trình duyệt. Panel dữ liệu thêm một bảng, một danh sách hoặc các con số từ dữ liệu monitor đã có,
  không cần viết code ([docs/customization.md](docs/customization.md), [docs/data-panels.md](docs/data-panels.md), tiếng Anh).
  Tính năng này tắt cho đến khi bạn bật.
- **Monitor task.** Ngoài ứng dụng, mỗi repository có thể có monitor riêng: mỗi task một tiến trình, một cơ sở dữ liệu và một
  danh tính, chỉ đọc, không có terminal.

### Giao diện và ngôn ngữ

Có giao diện tối và giao diện sáng tông ấm (hoặc theo hệ thống), và trang dùng tiếng Anh hoặc tiếng Việt.

### Dòng lệnh `caw`

Lệnh là `caw`; tên cũ `mcs` vẫn dùng được trong suốt các bản 5.x. `caw help` liệt kê các lệnh ([bên dưới](#các-lệnh)), còn
`caw help <command>` cho biết tùy chọn của từng lệnh.

### Tích hợp tùy chọn

- **Skill và plugin của Claude Code.** Cho phép agent khởi động, kiểm tra và theo dõi ứng dụng cùng các task giúp bạn
  ([SKILL.md](skills/claude-agent-workspace/SKILL.md), tiếng Anh). Skill không bao giờ tạo, gõ vào hay kết thúc một phiên
  terminal, trừ khi qua `term` theo một grant do bạn tạo.
- **MCP server.** `caw mcp --task <slug>` cung cấp dữ liệu của một task cho Claude Code qua stdio, chỉ đọc. Các công cụ đọc
  nội dung transcript bị tắt trừ khi bạn truyền `--include-text`, vì nội dung transcript là dữ liệu không đáng tin.
  `caw mcp --task <slug> --print-config` in lệnh đăng ký và không thay đổi gì.
- **Hook.** Nhận sự kiện trực tiếp mà không phải chờ lần đọc transcript kế tiếp. Hook thay đổi một file settings của Claude
  Code, ảnh hưởng mọi phiên dùng file đó, nên mặc định không có gì tự cài:

```bash
caw hooks install                 # cho biết file settings và các mục sẽ thêm; trên terminal sẽ hỏi tiếp, ngoài ra không ghi gì
caw hooks install --yes           # ghi luôn, không hỏi
caw hooks enable --task <slug>    # định tuyến sự kiện về một task (không bao giờ ghi file settings)
caw hooks verify --task <slug>    # file settings, đường dẫn, phiên bản handler, route file và một phép thử tổng hợp
caw hooks uninstall --yes
```

## Yêu cầu

- Node.js 22.22 trở lên (đã kiểm thử trên 22, 24 và 26). Không cần gì thêm: không trình biên dịch, không Python, không
  `npm install`, không build.
- Windows, macOS hoặc Linux (glibc), x64 hoặc arm64. Alpine (musl) được hỗ trợ ở mức cố gắng. Kết quả kiểm chứng theo nền tảng:
  [docs/platform-support.md](docs/platform-support.md). Dự án không dùng CI trên máy chủ: Linux được kiểm thử cục bộ trong
  Docker, Windows kiểm thử thủ công, còn macOS chưa được kiểm chứng tự động.
- Terminal cần Windows 10 1809 trở lên và `claude` có trong `PATH`. Đã kiểm chứng trên x64; file cho arm64 có đi kèm nhưng chưa
  chạy trên máy ARM64. Trên hệ điều hành khác, monitor vẫn chạy và trang báo rằng terminal không được hỗ trợ trên hệ này.

## Cài đặt

### A. Từ bản checkout

```bash
git clone https://github.com/HaAnhTun/monitoring-claude-sessions claude-agent-workspace
```

Không có bước build: chương trình đã build được commit sẵn. Trên Windows, chạy `start.bat` trong thư mục checkout. Trên hệ khác
chạy `node skills/claude-agent-workspace/scripts/caw.mjs start`.

Muốn cài thêm skill vào thư mục skills của Claude Code, chạy `install-skill.bat` (Windows; khi chạy không tham số, script còn có
thể ghi `caw.cmd` để gõ `caw` được ở mọi terminal) hoặc trình cài đặt:

```bash
cd claude-agent-workspace
node install.mjs                  # vào <CLAUDE_CONFIG_DIR hoặc ~/.claude>/skills/claude-agent-workspace
node install.mjs --project <dir>  # hoặc vào <dir>/.claude/skills/claude-agent-workspace
```

`--dry-run` in ra những gì sẽ làm, `--force` thay thế bản cài do script tạo, `--uninstall` gỡ bản cài đó, `--dest <dir>` chọn
một thư mục skills khác. `node install.mjs --help` liệt kê các tùy chọn.

### B. Plugin của Claude Code

Trong Claude Code:

```text
/plugin marketplace add HaAnhTun/monitoring-claude-sessions
/plugin install agent-workspace@agent-workspace
```

Plugin chứa skill và chương trình mà skill chạy. Plugin không cài hook và không đăng ký MCP server.

## Bắt đầu nhanh

Trong các lệnh dưới đây, `caw` là viết tắt của `node skills/claude-agent-workspace/scripts/caw.mjs`, chạy từ bản checkout. Nếu
`install-skill.bat` đã ghi `caw.cmd` cho bạn thì gõ nguyên như vậy. Bạn cũng có thể nhờ Claude Code "khởi động Claude Agent
Workspace" hoặc "theo dõi các phiên đang chạy".

```bash
caw start            # khởi động ứng dụng chạy nền và mở trình duyệt kèm mã truy cập dùng một lần
caw status           # địa chỉ, pid, số terminal đang chạy, autostart
caw open             # mở lại trang với mã mới, khởi động ứng dụng nếu cần
caw stop             # từ chối khi còn terminal đang chạy; --force sẽ kết thúc chúng
```

`start.bat` và `stop.bat` làm việc giống `caw start` và `caw stop`. Trong trang, chọn một thư mục rồi bấm "Phiên mới".

Ứng dụng không tự chạy lại sau khi khởi động lại máy hoặc đăng nhập lại: chạy `start.bat` hoặc `caw open`. Nếu muốn ứng dụng tự
khởi động mỗi lần đăng nhập (Windows, mặc định tắt):

```bash
caw autostart enable
caw autostart status
caw autostart disable
```

Một monitor task theo dõi một repository. Chạy các lệnh sau trong repository đó, hoặc truyền `--repo PATH`:

```bash
caw init --name "Nightly build"                 # tạo .claude/monitor/tasks/nightly-build/ (hoặc dùng lại nếu đã có)
caw configure --task nightly-build --reason "chỉ các phiên build" \
  --set 'session_rules=[{"match":"STEP=([A-Z0-9]+)","label":"build step {1}"}]'
caw start --task nightly-build                  # in ra URL, ví dụ http://127.0.0.1:8765
caw verify --task nightly-build                 # monitor đang chạy trả về dữ liệu hợp lệ
caw status --task nightly-build                 # URL, pid, thời gian chạy, số phiên theo trạng thái
caw stop --task nightly-build
```

Khi có sự cố, `caw doctor` (cho ứng dụng) hoặc `caw doctor --task <slug>` kiểm tra và in một dòng `fix:` cho mỗi vấn đề. Xem
[docs/troubleshooting.md](docs/troubleshooting.md) (tiếng Anh).

## Các lệnh

Khi không có `--task`, `--repo` hay `--root`, các lệnh `start`, `stop`, `restart`, `status`, `serve`, `verify`, `doctor`,
`check`, `events` và `wait` tác động lên ứng dụng. `open`, `autostart`, `config get` và `config set` là của riêng ứng dụng. Mọi
lệnh khác tác động lên một task, hoặc lên ứng dụng khi thêm `--user`. Lệnh nào cũng nhận `--json` để in một tài liệu cho máy
đọc.

| Lệnh                    | Công dụng                                                                 |
| ----------------------- | ------------------------------------------------------------------------- |
| `caw start`             | khởi động ứng dụng (hoặc monitor của một task) chạy nền                   |
| `caw stop`              | dừng; ứng dụng từ chối khi còn terminal đang chạy, trừ khi có `--force`   |
| `caw restart`           | dừng rồi khởi động lại để nạp mã mới                                      |
| `caw status`            | địa chỉ, pid, thời gian chạy; với ứng dụng có cả số terminal và autostart |
| `caw open`              | mở ứng dụng trong trình duyệt; `--print` in ra link đăng nhập             |
| `caw serve`             | chạy ở tiền cảnh                                                          |
| `caw verify`            | kiểm tra server đang chạy trả về dữ liệu hợp lệ                           |
| `caw doctor`            | kiểm tra Node, runtime, thư mục Claude, workspace và cổng                 |
| `caw check`             | kiểm tra những gì ứng dụng cần, hoặc kiểm tra cấu hình của task           |
| `caw autostart enable`  | tự khởi động ứng dụng khi đăng nhập (chỉ Windows)                         |
| `caw autostart disable` | bỏ chế độ đó                                                              |
| `caw autostart status`  | cho biết ứng dụng có tự khởi động khi đăng nhập không                     |
| `caw config get`        | xem giá trị và nguồn của một thiết lập của ứng dụng                       |
| `caw config set`        | đổi một thiết lập của ứng dụng                                            |
| `caw events`            | in các thay đổi của phiên thành từng dòng                                 |
| `caw wait`              | chờ một phiên đạt tới một điều kiện                                       |
| `caw customize`         | in hướng dẫn, các loại panel và schema để đổi bố cục                      |
| `caw layout`            | xem bố cục và xếp một thay đổi để bạn áp dụng trong trình duyệt           |
| `caw term`              | điều khiển bằng tác tử: mở, gửi prompt, chờ, đọc phiên khi có grant       |
| `caw discover`          | xem transcript, các phiên gần đây, file log và task của một repository    |
| `caw init`              | tạo task workspace, hoặc dùng lại cái đã có                               |
| `caw inspect`           | xem cấu hình đang có hiệu lực và trạng thái chạy của task                 |
| `caw configure`         | đổi cấu hình của task (được kiểm tra và ghi nhật ký)                      |
| `caw decide`            | ghi lại một quyết định của task                                           |
| `caw audit`             | kiểm tra các task workspace                                               |
| `caw instances list`    | liệt kê các task của repository kèm trạng thái và phiên bản               |
| `caw instances repair`  | cấp danh tính mới cho workspace bị sao chép hoặc đổi tên                  |
| `caw sessions list`     | liệt kê các phiên của task                                                |
| `caw sessions show`     | xem một phiên kèm bằng chứng, token và agent                              |
| `caw usage`             | lượng token theo model, phiên, ngày hoặc công cụ                          |
| `caw errors`            | các lỗi gần đây của task                                                  |
| `caw export`            | ghi dữ liệu của task ra file `.ndjson`                                    |
| `caw verify-completion` | kiểm tra bằng bằng chứng quan sát được xem một lần chạy đã xong chưa      |
| `caw diagnostics`       | ghi một báo cáo đã che thông tin nhạy cảm, chia sẻ được                   |
| `caw hooks install`     | cài các mục hook (chạy thử trừ khi có `--yes`)                            |
| `caw hooks uninstall`   | gỡ các mục đó (chạy thử trừ khi có `--yes`)                               |
| `caw hooks status`      | cho biết hook được cài ở đâu                                              |
| `caw hooks verify`      | kiểm tra việc cài hook                                                    |
| `caw hooks enable`      | định tuyến sự kiện hook về một task                                       |
| `caw hooks disable`     | ngừng định tuyến                                                          |
| `caw ingest replay`     | đọc lại spool hook của task                                               |
| `caw mcp`               | chạy MCP server chỉ đọc của task, hoặc in cách đăng ký                    |
| `caw backup`            | sao lưu cơ sở dữ liệu và các file tham chiếu của task                     |
| `caw backup list`       | liệt kê các bản sao lưu                                                   |
| `caw backup restore`    | khôi phục cơ sở dữ liệu từ một bản sao lưu                                |
| `caw upgrade`           | nâng task lên runtime này, có sao lưu trước                               |
| `caw migrate-workspace` | chuyển đổi task workspace tạo trước bản 4.0                               |
| `caw config migrate`    | chuyển các file cấu hình sang schema mới nhất                             |
| `caw db migrate`        | áp dụng các migration còn thiếu của cơ sở dữ liệu                         |
| `caw db rebuild`        | dựng lại cơ sở dữ liệu từ các nguồn trên đĩa                              |
| `caw db reimport`       | đọc lại transcript để lấy lại các bản ghi                                 |
| `caw cleanup`           | xóa trạng thái cũ, log, bản sao lưu hoặc dữ liệu cũ                       |
| `caw version`           | in phiên bản, code stamp và phiên bản Node                                |
| `caw help`              | liệt kê các lệnh, hoặc tùy chọn của một lệnh                              |

## Quyền riêng tư và bảo mật

Mô hình mối đe dọa, kèm test hoặc file đứng sau từng khẳng định, nằm ở [docs/security.md](docs/security.md) (tiếng Anh).

- Server chỉ lắng nghe trên `127.0.0.1` và kiểm tra header `Host` và `Origin`. Đó là lớp bảo vệ trước các trang web khác,
  **không phải xác thực**: ai truy cập được cổng thì đọc được trang.
- Terminal là ngoại lệ: khởi động, gõ vào và kết thúc một phiên đều cần mã truy cập dùng một lần của lần chạy ứng dụng này,
  hoặc, với điều khiển bằng tác tử khi bạn đang bật, mã bí mật của một grant do bạn tạo.
- Transcript chứa prompt của bạn, nội dung file và có thể cả thông tin bí mật. Đừng bao giờ mở, chuyển tiếp hay tunnel cổng này
  ra ngoài.
- Monitor chỉ đọc: không bao giờ ghi vào transcript hay cấu hình của Claude Code. Cơ sở dữ liệu chỉ chứa metadata; nội dung
  transcript được đọc từ file khi trang cần.
- Không truy cập mạng nào ngoài server loopback; trang web không tải gì từ internet.
- Mã truy cập nằm trong phần fragment của URL, chỉ dùng được một lần và được đổi lấy một cookie HttpOnly; cookie này cũng bảo vệ
  nội dung transcript mà ứng dụng trả về. Link đăng nhập là một mật khẩu: nó mở được terminal chạy `claude` với quyền của bạn.
- Đầu ra của terminal chỉ giữ trong bộ nhớ; ứng dụng không ghi nó ra file hay cơ sở dữ liệu nào. Bản thân `claude` vẫn ghi cuộc
  trò chuyện vào transcript của nó.
- **Những gì vẫn mở cho mọi chương trình cục bộ**, kể cả chương trình của tài khoản khác. Trên ứng dụng: danh sách phiên, thư
  mục dự án, nhãn lấy từ prompt đầu tiên và thư mục làm việc của mọi dự án, danh sách sự kiện và luồng theo dõi kèm tóm tắt
  ngắn đã che của đầu vào công cụ, và cấu hình đang có hiệu lực (đừng đặt bí mật vào `terminal.args`). Trên monitor của task:
  mọi thứ nó hiển thị, kể cả nội dung transcript, vì nó không có đăng nhập.

## Nâng cấp từ Session monitor

- Các tên đã đổi (lệnh `caw`, thư mục skill `claude-agent-workspace`, plugin `agent-workspace`, biến `CAW_*`). Tên cũ vẫn dùng
  được trong suốt các bản 5.x; workspace, cơ sở dữ liệu và hook đã cài không cần chuyển đổi.
- Thứ tự là **stop, install, start**: dừng ứng dụng và mọi monitor task, cài bản mới, rồi khởi động lại.
- `node install.mjs` biến thư mục skill cũ thành thư mục chuyển tiếp, nên các mục hook và script cũ vẫn chạy.
- Người dùng plugin cài `agent-workspace` rồi gỡ `session-monitor`.

Đầy đủ từng bước và cách quay lại:
[docs/migrating-from-session-monitor.md](docs/migrating-from-session-monitor.md) (tiếng Anh).

### Workspace tạo trước bản 4.0

Bản 4.0 chỉ đọc biểu thức chính quy cú pháp JavaScript. Một task workspace do phiên bản cũ tạo ra (cú pháp regex của Python như
`(?P<name>...)`, chưa có `instance.json`) cần chuyển đổi một lần:

```bash
caw stop --task <slug>
caw migrate-workspace --task <slug>            # chạy thử: cho thấy sẽ đổi gì, không ghi gì
caw migrate-workspace --task <slug> --apply    # sao lưu vào data/backups/ trước, rồi chuyển đổi
```

## Cấu hình

Các khóa của ứng dụng và của task, cùng cú pháp biểu thức chính quy, nằm ở [docs/configuration.md](docs/configuration.md) (tiếng
Anh). Đổi cấu hình task bằng `caw configure --task <slug>`, cấu hình ứng dụng bằng `caw config set` hoặc
`caw configure --user`, sau đó `caw restart`:

```bash
caw config set terminal.args '["--model","opus"]'
caw restart
```

Các biến môi trường làm thay đổi cách sản phẩm chạy. Khi đặt cả hai tên, tên `CAW_` thắng.

| Tên                 | Tên cũ              | Ý nghĩa                                                             |
| ------------------- | ------------------- | ------------------------------------------------------------------- |
| `CAW_HOME`          | `MCS_HOME`          | thư mục riêng của người dùng cho ứng dụng, khóa và route file       |
| `CAW_LOG_LEVEL`     | `MCS_LOG_LEVEL`     | mức log của server                                                  |
| `CAW_HOOK_DISABLE`  | `MCS_HOOK_DISABLE`  | `1`: trình xử lý hook không làm gì                                  |
| `CAW_FS_WATCH`      | `MCS_FS_WATCH`      | `0` tắt gợi ý thay đổi file                                         |
| `CAW_LAUNCHER_MODE` | `MCS_LAUNCHER_MODE` | `bundle` hoặc `dev`: launcher chạy chương trình nào                 |
| `CAW_DEBUG`         | `MCS_DEBUG`         | `1` thêm stack vào lỗi                                              |
| `CAW_NODE_PATH`     | không có            | `node.exe` mà các file `.bat` dùng                                  |
| `CAW_NO_PROMPT`     | không có            | các file `.bat` không dừng chờ hay hỏi                              |
| `CLAUDE_CONFIG_DIR` | không có            | thư mục Claude Code cần đọc (biến của Claude, mặc định `~/.claude`) |

## Tài liệu

| Bạn muốn                        | Đọc                                                                                                                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| cài đặt, cập nhật hoặc gỡ       | [docs/install.md](docs/install.md), [docs/platform-support.md](docs/platform-support.md)                                                                                         |
| chạy lần đầu                    | [docs/quickstart.md](docs/quickstart.md), [docs/ui-guide.md](docs/ui-guide.md)                                                                                                   |
| đổi cấu hình                    | [docs/configuration.md](docs/configuration.md), [docs/cli.md](docs/cli.md)                                                                                                       |
| vận hành hằng ngày và sửa sự cố | [docs/operations.md](docs/operations.md), [docs/troubleshooting.md](docs/troubleshooting.md)                                                                                     |
| sắp xếp các panel trên trang    | [docs/customization.md](docs/customization.md), [docs/customization/store.md](docs/customization/store.md)                                                                       |
| dùng terminal và các tín hiệu   | [docs/attention.md](docs/attention.md), [docs/session-restore.md](docs/session-restore.md), [docs/watching.md](docs/watching.md), [docs/agent-control.md](docs/agent-control.md) |
| sắp xếp trang, thêm panel       | [docs/customization.md](docs/customization.md), [docs/data-panels.md](docs/data-panels.md)                                                                                       |
| nối với Claude Code             | [docs/mcp.md](docs/mcp.md), [docs/hooks.md](docs/hooks.md)                                                                                                                       |
| hiểu cách công cụ được xây      | [docs/architecture.md](docs/architecture.md), [docs/data-model.md](docs/data-model.md), [docs/instance-isolation.md](docs/instance-isolation.md), [docs/api.md](docs/api.md)     |
| đánh giá công cụ bảo vệ được gì | [docs/security.md](docs/security.md), [SECURITY.md](SECURITY.md)                                                                                                                 |
| sửa mã nguồn                    | [CONTRIBUTING.md](CONTRIBUTING.md), [docs/development.md](docs/development.md), [docs/testing.md](docs/testing.md), [docs/adr-index.md](docs/adr-index.md)                       |
| xem những gì đã đổi             | [CHANGELOG.md](CHANGELOG.md), [docs/migrating-from-session-monitor.md](docs/migrating-from-session-monitor.md)                                                                   |

Các tài liệu viết bằng tiếng Anh. Trang giới thiệu này có thêm bản tiếng Việt, và trang web của ứng dụng có cả hai ngôn ngữ.

## Phát triển

Mã nguồn là một npm workspace trong `runtime/` (TypeScript: `shared`, `engine`, `server`, `cli`, `web`, `testkit`). Người dùng
chạy bundle đã commit sẵn trong `skills/claude-agent-workspace/bundle/`; lập trình viên build từ mã nguồn.

```bash
cd runtime
npm ci
npm run build          # TypeScript và giao diện web
npm test               # các bộ test unit, web, integration, isolation, resilience và security
npm run bundle         # build lại bundle được commit
npm run bundle:check   # chứng minh bundle đã commit trùng với một bản build mới
npm run docker:posix   # chạy các cổng kiểm tra trong container Linux dùng một lần (cần Docker)
```

Chi tiết: [docs/development.md](docs/development.md) và [docs/architecture.md](docs/architecture.md) (tiếng Anh).

## Trạng thái và giới hạn đã biết

- Bản 4.0.0 cộng phần làm sau đó (xem [CHANGELOG.md](CHANGELOG.md)).
- Linux được kiểm thử trong Docker, Windows kiểm thử thủ công; macOS chưa được kiểm chứng tự động.
- Terminal chỉ chạy trên Windows, và chưa được kiểm thử trên ARM64.
- Panel Docker báo lỗi khi Docker daemon không chạy; các panel khác không bị ảnh hưởng.
- Khi hook tắt, thanh trên có thể hiện ingestion là "down" dù việc nhập transcript vẫn chạy; đây là lỗi hiển thị đã biết.
- Monitor của task không có đăng nhập. Những gì còn mở trên ứng dụng được liệt kê ở mục
  [Quyền riêng tư và bảo mật](#quyền-riêng-tư-và-bảo-mật).

## Giấy phép

[MIT](LICENSE.txt). Mã bên thứ ba được đóng gói: `skills/claude-agent-workspace/bundle/THIRD-PARTY-NOTICES.txt`.
