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

Lệnh `claude plugin install` **không hỏi** các thiết lập của plugin. Bạn phải truyền chúng bằng `--config` lúc cài, rồi nhập mật khẩu trong Claude Code. Nếu bỏ qua bước này, plugin chỉ có các tool đọc và mọi lệnh cần đăng nhập đều báo thiếu mật khẩu.

**Bước 4.1: cài plugin kèm thiết lập.** Thay URL nếu backend không chạy trên chính máy Kali:

```bash
claude plugin marketplace add iaohkut/ScanTool
claude plugin install scantool@scantool \
  --config url=http://127.0.0.1:8787 \
  --config allow_writes=true \
  --config language=en
```

| Thiết lập | Giá trị | Mặc định |
|---|---|---|
| `url` | URL backend ở bước 1 | `http://127.0.0.1:8787` |
| `allow_writes` | `true` để Claude tạo task, ghi tài sản và phát hiện, chạy engagement; `false` nếu chỉ xem | `false` |
| `language` | `en`, `ko`, `zh-Hans`, `zh-Hant`, `ja` hoặc `es` | `en` |

**Bước 4.2: nhập mật khẩu `admin`.** Mở Claude Code rồi gõ:

```text
/plugin configure scantool@scantool
```

1. Nhập mật khẩu `admin` đã đặt ở `/setup`. Ô nhập được che, và Claude Code lưu mật khẩu trong kho bí mật của nó.
2. Thoát Claude Code rồi mở lại để plugin nhận thiết lập mới.

Cũng có thể truyền `--config password=...` ngay ở bước 4.1, nhưng khi đó mật khẩu sẽ nằm trong lịch sử shell.

**Đổi thiết lập sau này:** chạy lại `/plugin configure scantool@scantool`, rồi mở lại Claude Code. Gỡ plugin (`claude plugin uninstall`) sẽ xóa luôn các thiết lập; cài lại thì phải làm lại bước 4.1 và 4.2.

Lần chạy đầu của mỗi phiên bản plugin, plugin tự cài các gói phụ thuộc bằng `npm ci`. Lần đó sẽ chậm hơn một chút.

## 5. Kiểm tra

Mở Claude Code trong một thư mục bất kỳ:

```bash
claude
```

Sau đó:

- `/mcp`: dòng `plugin:scantool:scantool` phải ở trạng thái **connected**.
- Bảo Claude chạy `scantool_health`. Trong kết quả, mục `adapter` phải là `"credentials": true` (đã có mật khẩu) và `"writes_enabled": true` (đã bật quyền ghi).
- `/scantool:status`: hiện danh sách task của ScanTool.
- `/scantool:findings`: hiện các phát hiện. Có thể lọc, ví dụ `/scantool:findings 3 high`.

## 6. Cho Claude Code tự kiểm thử (engagement)

Cần đặt `allow_writes=true` và nhập mật khẩu ở bước 4. Nếu thiếu một trong hai, `/scantool:engage` sẽ dừng ngay và chỉ cho bạn lệnh cần chạy.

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

**Claude báo thiếu `scantool_create_task`, `scantool_engage` hoặc báo "no password set" / "Set SCANTOOL_TOKEN or SCANTOOL_PASSWORD"**

Plugin chưa có thiết lập: thường là do cài bằng `claude plugin install` mà không có `--config`. Làm lại bước 4:

1. Bật quyền ghi và nhập mật khẩu bằng `/plugin configure scantool@scantool` (hoặc gỡ plugin rồi cài lại theo bước 4.1).
2. Mở lại Claude Code.
3. Kiểm tra lại mục `adapter` trong kết quả `scantool_health`.

Không để Claude chạy kiểm thử bằng script hay công cụ khác khi chưa engagement được: lúc đó guard không kiểm tra lệnh nào.

**Mọi lệnh đều bị chặn với thông báo "the plugin has no ScanTool password configured"**

Thông báo này đến từ hook guard. Nếu bạn chưa nhập mật khẩu, làm bước 4.2. Nếu đã nhập mà vẫn gặp, có thể hook không nhận được mật khẩu từ thiết lập plugin. Khi đó đặt mật khẩu qua biến môi trường rồi mở lại Claude Code:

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
