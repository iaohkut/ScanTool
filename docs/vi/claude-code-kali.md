# Dùng plugin ScanTool cho Claude Code trên Kali Linux

Hướng dẫn này cài plugin ScanTool vào Claude Code trên máy Kali. Sau khi cài, bạn xem được task và phát hiện của ScanTool ngay trong Claude Code. Bạn cũng có thể để Claude Code tự kiểm thử một mục tiêu lab, trong đúng phạm vi task ScanTool cho phép.

> Chỉ dùng với mục tiêu lab mà bạn được phép kiểm thử. Guard của plugin là lớp bảo vệ phụ, không thay được tường lửa hay việc kiểm soát lưu lượng ra ngoài.

## Cần có

| Thành phần | Yêu cầu |
|---|---|
| Backend ScanTool | Đang chạy, và Kali truy cập được (mặc định cổng `8787`) |
| Node.js | Bản 22 trở lên, có `npm`, và máy truy cập được npm registry ở lần chạy đầu |
| Claude Code | Đã cài và đăng nhập (ví dụ bằng gói Claude subscription) |
| Docker | Chỉ cần khi chạy backend ngay trên Kali |

## 1. Chạy backend ScanTool

Plugin chỉ là cầu nối. Nó gọi tới backend ScanTool, nên backend phải chạy trước. Chọn một trong hai cách sau.

### Cách A: chạy ngay trên Kali (nên dùng)

```bash
git clone https://github.com/iaohkut/ScanTool.git scantool
cd scantool
./install.sh
```

`install.sh` dùng Docker, nên Docker phải đang chạy. Nếu chưa có Docker:

```bash
sudo apt update && sudo apt install -y docker.io docker-compose
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"   # đăng xuất rồi đăng nhập lại để có hiệu lực
```

Sau khi cài xong:

1. Mở `http://127.0.0.1:8787`.
2. Lần đầu, trang sẽ chuyển tới `/setup`. Đặt mật khẩu cho tài khoản `admin` ở đó.
3. Ghi lại mật khẩu này, vì plugin cần dùng.

URL backend cho plugin là `http://127.0.0.1:8787`.

### Cách B: dùng backend chạy trên máy khác

Nếu backend chạy trên một máy khác, ví dụ máy Windows, URL backend là `http://<IP-máy-đó>:8787`. Kiểm tra từ Kali:

```bash
curl -s http://<IP-máy-đó>:8787/api/health
```

Chỉ mở cổng `8787` trong mạng lab mà bạn kiểm soát.

## 2. Cài Node.js 22 trở lên

Kiểm tra phiên bản hiện có:

```bash
node -v
```

Nếu thấp hơn `v22`, cài bằng nvm:

```bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc   # hoặc ~/.zshrc nếu dùng zsh (mặc định trên Kali)
nvm install 22
nvm alias default 22
```

Lệnh `node` phải có trong `PATH` của shell mà bạn dùng để mở Claude Code. Hook guard của plugin chạy bằng `node`.

## 3. Cài và đăng nhập Claude Code

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude
```

Trong Claude Code, gõ `/login` rồi đăng nhập bằng tài khoản Claude của bạn. Claude Code tự suy luận bằng tài khoản này. Plugin không bao giờ chuyển thông tin đăng nhập Claude cho backend ScanTool.

## 4. Cài plugin

```bash
claude plugin marketplace add iaohkut/ScanTool
claude plugin install scantool@scantool
```

Claude Code sẽ hỏi bốn thiết lập:

| Thiết lập | Giá trị |
|---|---|
| URL backend | URL ở bước 1, ví dụ `http://127.0.0.1:8787` |
| Mật khẩu | Mật khẩu `admin` đã đặt ở `/setup`. Claude Code lưu nó trong kho bí mật. |
| Cho phép ghi | `true` nếu muốn Claude tạo task, ghi phát hiện hoặc chạy engagement; `false` nếu chỉ xem |
| Ngôn ngữ | `en`, `ko`, `zh-Hans`, `zh-Hant`, `ja` hoặc `es` |

Muốn đổi các thiết lập này sau, vào `/plugin`, chọn ScanTool rồi Configure.

Lần chạy đầu của mỗi phiên bản plugin, plugin tự cài các gói phụ thuộc bằng `npm ci`. Lần đó sẽ chậm hơn một chút.

## 5. Kiểm tra

Mở Claude Code trong một thư mục bất kỳ:

```bash
claude
```

Sau đó:

- `/mcp`: dòng `plugin:scantool:scantool` phải ở trạng thái **connected**.
- `/scantool:status`: hiện danh sách task của ScanTool.
- `/scantool:findings`: hiện các phát hiện. Có thể lọc, ví dụ `/scantool:findings 3 high`.

## 6. Cho Claude Code tự kiểm thử (engagement)

Cần bật **Cho phép ghi** ở bước 4.

1. Tạo một thư mục riêng cho đợt kiểm thử rồi mở Claude Code trong đó:

   ```bash
   mkdir -p ~/lab-test && cd ~/lab-test && claude
   ```

2. Chạy engagement với mục tiêu lab của bạn:

   ```text
   /scantool:engage http://10.10.10.5
   ```

   Claude sẽ:
   - xác nhận phạm vi với bạn;
   - tạo task ScanTool ở trạng thái tạm dừng (agent của ScanTool không chạy task này);
   - khóa thư mục này vào task;
   - cho subagent `recon` dò và ghi tài sản, không khai thác;
   - cho subagent `tester` thử từng giả thuyết. `tester` chỉ ghi phát hiện khi tái hiện được.

3. Trong lúc engagement, mọi lệnh Bash, WebFetch và lệnh MCP trong thư mục này đều được backend kiểm tra theo luật của task, từng mục tiêu một:
   - Lệnh nhắm ra ngoài phạm vi bị chặn.
   - Nếu không kiểm tra được (ví dụ backend tắt), lệnh cũng bị chặn.
   - Thư mục không engagement thì không bị ảnh hưởng.

4. Khi xong:
   - `/scantool:report`: Claude viết báo cáo Markdown từ dữ liệu ScanTool đã ghi.
   - Bảo Claude chạy `scantool_disengage` để gỡ khóa thư mục.

Có thể xem trạng thái bất cứ lúc nào bằng cách bảo Claude chạy `scantool_engagement_status`.

## Xử lý sự cố

**Mọi lệnh đều bị chặn với thông báo "the plugin has no ScanTool password configured"**

Hook guard không nhận được mật khẩu từ thiết lập plugin. Đặt mật khẩu qua biến môi trường rồi mở lại Claude Code:

```bash
export SCANTOOL_PASSWORD='mật-khẩu-admin'
claude
```

Muốn khỏi gõ lại mỗi lần:

1. Thêm dòng `export` ở trên vào `~/.zshrc` (hoặc `~/.bashrc`).
2. Giới hạn quyền đọc file đó:

   ```bash
   chmod 600 ~/.zshrc
   ```

**`/mcp` báo plugin không kết nối được**

- Kiểm tra `node -v` cho ra `v22` trở lên trong cùng shell mở Claude Code.
- Kiểm tra máy truy cập được npm registry, vì lần đầu plugin cần chạy `npm ci`.
- Kiểm tra URL backend: `curl -s <URL>/api/health`.

**Lệnh bị chặn với thông báo "ScanTool guard could not check this call, so it was blocked"**

Backend không phản hồi. Kiểm tra `docker ps` (cách A) hoặc kết nối mạng tới máy chạy backend (cách B).

**Thư mục bị khóa và không gỡ được**

Bảo Claude chạy `scantool_disengage`. Lệnh này gỡ được cả khi file engagement bị hỏng. Không sửa tay thư mục `.scantool/`: guard chặn mọi chỉnh sửa vào đó.

## Giới hạn cần biết

- Guard chỉ tìm mục tiêu ở mức cố gắng tốt nhất. Mục tiêu nằm trong biến, bị mã hóa, hoặc được đọc từ file có thể lọt qua. Nếu cần chặn chắc chắn, dùng thêm tường lửa hoặc allowlist mạng của sandbox Claude Code.
- Mỗi lệnh khớp với matcher của guard đều khởi động một tiến trình Node ngắn, kể cả trong thư mục không engagement, nên Claude Code chậm đi một chút.
- Token đăng nhập của guard lưu trong file `guard-session.json` ở thư mục dữ liệu của plugin. File này chỉ người dùng hiện tại đọc được.

Tài liệu chi tiết hơn (tiếng Anh) nằm ở [adapters/agent/README.md](../../adapters/agent/README.md).
