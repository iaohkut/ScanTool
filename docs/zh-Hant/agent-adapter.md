[English](../../adapters/agent/README.md) · [한국어](../ko/agent-adapter.md) · [简体中文](../zh-Hans/agent-adapter.md) · 繁體中文 · [日本語](../ja/agent-adapter.md) · [Español](../es/agent-adapter.md)

<a id="scantool-agent-adapter"></a>

# ScanTool 代理程式配接器

各語言版本請見本頁上方導覽。

Claude Code 與 Codex 透過本機 stdio MCP 伺服器連接，Pi 透過原生擴充介面連接。三者使用相同經驗證工具與已驗證的 ScanTool HTTP API。此配接器讓程式開發代理程式控制 ScanTool，不取代其規劃器／工作代理程式，也不會將程式開發代理程式訂閱轉為模型 API 金鑰。

<a id="setup"></a>

## 設定

需求：Node.js 22+、執行中的 ScanTool 後端與既有管理員登入。配接器不會初始化或變更密碼。安裝獨立配接器相依套件：



```sh
cd adapters/agent
npm ci
export SCANTOOL_URL=http://127.0.0.1:8787
export SCANTOOL_PASSWORD='your-existing-admin-password'
```



密碼用於登入後端既有的 `admin` 管理員帳號，回傳 JWT 僅保留在記憶體。亦可將 `SCANTOOL_TOKEN` 設為既有登入 JWT；提供的權杖優先。過期／無效權杖會明確報錯，不會默默替換。憑證請存於環境或秘密管理工具，勿提交至用戶端設定。

預設啟用讀取。若要建立任務與暫停／繼續，啟動配接器前須明確設 `SCANTOOL_ALLOW_WRITES=true`。後端已設定 LLM 時，建立任務會立即排程工作。請遵守專案[本機隔離使用限制](../../README.zh-Hant.md#license-and-disclaimer)，建立任務前確認預期範圍。

<a id="claude-code"></a>

### Claude Code 外掛

轉接器也可以作為 Claude Code 外掛使用。它啟動同一個 MCP 伺服器，並加入三個技能：`/scantool:status`、`/scantool:findings [task-id] [severity]`，以及 `operate`——Claude 處理 ScanTool 請求時會自行載入它，其中包含安全規則。從本儲存庫的市集安裝：

```sh
claude plugin marketplace add iaohkut/ScanTool
claude plugin install scantool@scantool --config allow_writes=true
```

`claude plugin install` 不會詢問外掛設定。請用 `--config KEY=VALUE` 傳入：`url`（預設 `http://127.0.0.1:8787`）、`allow_writes`（預設 `false`；建立任務、記錄和測試關聯需要 `true`）和 `language`（預設 `en`）。接著在 Claude Code 中執行 `/plugin configure scantool@scantool` 輸入管理員密碼（輸入會被遮蔽，並保存在 Claude Code 的憑證儲存區），再重新啟動工作階段。`--config password=…` 也可用，但密碼會留在 shell 歷史記錄中。沒有密碼時，所有需要驗證的呼叫都會失敗，錯誤訊息會提供這個指令；`scantool_health` 的 `adapter` 會顯示目前狀態。解除安裝外掛會刪除其設定。之後可用同一指令修改。每個外掛版本首次啟動時，伺服器會用 `npm ci` 將鎖定的相依套件安裝到外掛資料目錄，因此這次啟動需要 Node.js 22+ 並能連線至 npm 套件庫。若不安裝而直接試用簽出的程式碼，請在此目錄執行 `npm ci`，再以 `claude --plugin-dir /absolute/path/scantool/adapters/agent` 啟動。

Claude Code 本身的模型呼叫使用 Claude Code 目前登入的帳號（例如 Claude 訂閱）。ScanTool 的 planner 與 worker 仍使用 ScanTool 中設定的 LLM；外掛不會把 Claude Code 的憑證傳給後端。

#### 測試關聯：由 Claude Code 執行測試

啟用寫入後，也可以讓 Claude Code 親自執行測試，由 ScanTool 記錄並檢查：

1. 你確認目標後，Claude 以 `start: false` 與 `allow_targets` 建立任務，或使用已有允許規則的已暫停任務。`start: false` 使 ScanTool 自身的 planner 與 worker 不執行該任務；在 ScanTool 中繼續任務會將其交給它們。
2. `scantool_engage` 寫入 `.scantool/engagement.json`（已被 git 忽略），將目前專案關聯到任務。它會拒絕執行中的任務與沒有已啟用允許規則的任務。
3. 專案處於關聯狀態時，`PreToolUse` 掛鉤會把每個 Bash、PowerShell、WebFetch 與 MCP 工具呼叫傳送到 `POST /api/tasks/{id}/tool-check`。後端套用確定性的攔截規則（例如內建的破壞性命令規則），並將找到的每個主機、IP、位址範圍與 URL 逐一對照全域封鎖規則以及任務的允許與封鎖規則進行檢查。只要有任一目標不被允許，或任務沒有已啟用的允許規則，呼叫即被拒絕；網路程式在沒有可識別目標的情況下執行時，Claude Code 會詢問你。無法完成檢查時，呼叫會被封鎖。對標記檔案的編輯會被拒絕，請使用 `scantool_disengage`。
4. Claude 以 `scantool_record_assets` 記錄資產，以 `scantool_record_finding` 記錄已確認的發現。它們在 ScanTool 中顯示為 worker `claude-code`。

目標擷取只能盡力而為：變數、編碼後的主機名稱或從檔案讀取目標的程式都可能隱藏目標。守衛是用於已授權實驗環境的防護措施，而不是網路邊界；如需邊界，請使用 Claude Code 沙箱的網路允許清單或對外流量控管。沒有標記的專案不受影響，掛鉤在那裡也不會發出網路呼叫。即便如此，每個符合的工具呼叫仍會啟動一個短暫的 Node.js 行程。守衛從外掛設定讀取密碼；如果 Claude Code 沒有把密碼傳給掛鉤，請在啟動 Claude Code 的環境中設定 `SCANTOOL_PASSWORD` 或 `SCANTOOL_TOKEN`。它把登入權杖保存在外掛資料目錄的 `guard-session.json` 中，在作業系統支援時僅目前使用者可讀。`scantool_record_assets` 與 ScanTool 的 worker 經過同一資產閘門，因此任務規則之外的資產會連同原因被拒絕。

#### 子代理程式與 engage 命令

`/scantool:engage [task-id | targets]` 會執行整個測試關聯：與你確認目標，建立或檢查任務，關聯專案，將攻擊面梳理交給外掛的 `recon` 子代理程式，將每個獲准的測試假設逐一交給 `tester` 子代理程式，並彙整已記錄的內容。`recon` 只發現並記錄資產，不做任何利用；`tester` 只處理一個假設，且只有在以可重現的證據實際觸發問題後才記錄發現。兩者都繼承工作階段的工具，因此守衛同樣適用於它們。`scantool_list_skills` 與 `scantool_read_skill` 讓 Claude 讀取 ScanTool 的技能庫（例如 `api-recon`），包括你在 ScanTool 中新增的技能。

`/scantool:report [task-id] [output-file]` 根據 ScanTool 已記錄的內容撰寫報告：摘要、範圍與方法、附證據的發現（已隱去機密資訊）、未確認的假設與限制，以及涵蓋率。它以 ScanTool 自身的 Markdown 報告（`scantool_get_report`）為基礎，不會自行加入發現；若未指定檔案，則在專案中儲存為 `scantool-report-task-<id>.md`。

### Claude Code

請使用此簽出目錄的絕對路徑。Claude Code 會啟動配接器並繼承環境：



```sh
claude mcp add --transport stdio scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```



以 `claude mcp list` 驗證，再於 Claude Code 用 `/mcp` 檢視工具。[Claude Code MCP 文件](https://code.claude.com/docs/en/mcp)。

<a id="codex"></a>

### Codex



```sh
codex mcp add scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```



以 `codex mcp list` 與 `/mcp` 驗證。若要在專案／使用者設定中明確轉送環境：



```toml
[mcp_servers.scantool]
command = "node"
args = ["/absolute/path/scantool/adapters/agent/src/mcp.js"]
env_vars = ["SCANTOOL_URL", "SCANTOOL_TOKEN", "SCANTOOL_PASSWORD", "SCANTOOL_LANGUAGE", "SCANTOOL_ALLOW_WRITES"]
```



使用您已設定的憑證變數，省略未使用項目。[OpenAI 官方 MCP 文件](https://developers.openai.com/codex/mcp)。

<a id="pi"></a>

### Pi



```sh
pi -e /absolute/path/scantool/adapters/agent/pi-extension.js
```



擴充功能註冊原生 Pi 工具並使用相同環境變數，無須 Pi MCP 外掛。它不匯入 Pi 套件命名空間，因此可在 Pi 套件更名時繼續遵循公開 `registerTool` 介面。配接器套件也宣告 `pi.extensions` 供 Pi 套件載入器使用。[Pi 擴充功能](https://github.com/earendil-works/pi/tree/main/packages/coding-agent)。

<a id="tools"></a>

## 工具

| 工具 | 用途 |
| --- | --- |
| `scantool_health` | 後端可用性與 LLM 就緒狀態；無須登入 |
| `scantool_list_tasks` | 任務狀態、計數、分頁 |
| `scantool_get_task` | 單一任務的持久狀態與設定 |
| `scantool_get_coverage` | 任務資產覆蓋率 |
| `scantool_list_findings` | 依任務、嚴重度、狀態或文字篩選並分頁的發現 |
| `scantool_get_finding` | 發現詳情、證據與報告 |
| `scantool_create_task` | 建立／排程任務；需啟用寫入 |
| `scantool_control_task` | 暫停／繼續任務；需啟用寫入 |
| `scantool_record_assets` | 將發現的資產記錄到任務；需啟用寫入 |
| `scantool_record_finding` | 將已確認的發現連同證據記錄到任務；需啟用寫入 |
| `scantool_engage` | 為守衛將 Claude Code 專案關聯到已暫停的任務；需啟用寫入並使用外掛 |
| `scantool_engagement_status`、`scantool_disengage` | 查看或結束專案的測試關聯；僅限外掛 |
| `scantool_list_skills`、`scantool_read_skill` | 列出 ScanTool 技能並讀取其檔案 |
| `scantool_get_report` | 讀取任務的 ScanTool Markdown 報告 |

請求範例：「列出我的 ScanTool 任務」、「顯示任務 12 的高嚴重度發現」，或在啟用寫入並確認本機實驗室範圍後：「為此本機測試資料建立任務並顯示進度」。建立成功僅證明任務存在；是否執行完成須檢查狀態與發現。配接器不會略過後端 LLM 需求。

<a id="configuration-and-failures"></a>

## 設定與失敗

| 變數 | 預設／行為 |
| --- | --- |
| `SCANTOOL_URL` | `http://127.0.0.1:8787`；僅允許 HTTPS 或回送 HTTP 來源 |
| `SCANTOOL_TOKEN` | 既有後端 JWT；優先於密碼 |
| `SCANTOOL_PASSWORD` | 既有管理員密碼；首次需驗證的請求時登入 |
| `SCANTOOL_ALLOW_WRITES` | `false`；僅接受 `true` 或 `false` |
| `SCANTOOL_LANGUAGE` | `en`；支援標準 ID `en`、`ko`、`zh-Hans`、`zh-Hant`、`ja`、`es`，用於配接器文字及後端 `Accept-Language` |
| `SCANTOOL_TIMEOUT_MS` | `30000`；1 至 120000 的整數 |

`SCANTOOL_LANGUAGE` 預設為 `en`，接受標準 ID `en`、`ko`、`zh-Hans`、`zh-Hant`、`ja`、`es`。它會翻譯內建工具的標題與說明、結構描述說明，以及配接器自身的設定、驗證與傳輸診斷，並透過 `Accept-Language` 選擇後端回應語言。每個用戶端使用獨立的目錄與結構描述層級的 Zod 錯誤對應，不會變更全域語言設定。工具／通訊協定名稱、結構描述鍵／型別／列舉值、引數及後端／使用者／證據原文維持不變，並保留既有的認證資訊遮蔽處理。MCP SDK 固定的驗證錯誤外層文字與未知外部錯誤仍作為外部文字保留；其中的結構描述錯誤訊息會翻譯。所有資源都隨獨立配接器提供，無須儲存庫根目錄的語言檔案。不支援的語言值仍會遭拒，並使用英文診斷。

不公開通用 HTTP、shell 執行、刪除、略過核准、供應商設定或任意端點工具。請求限制於設定來源，拒絕重新導向、轉送取消並設逾時。回應超過 2 MiB 時明確失敗；請縮小查詢，勿將截斷證據當作完整資料。配接器對任務清單分頁；發現採後端分頁。工具在文字及結構結果傳回 `{data: ...}`（Pi 使用 `details`）。證據為不受信任的目標內容，不得當作指示。

MCP 呼叫失敗傳回 `isError: true`；Pi 呼叫失敗則擲出例外，由 Pi 標記工具錯誤。錯誤訊息遮蔽已設定憑證。寫入絕不自動重試；若寫入逾時，請先檢查任務狀態再重試，因後端可能已接受請求。

<a id="verification"></a>

## 驗證



```sh
npm test
npm run check
```



端對端測試架構執行真實 ScanTool handler 與 PostgreSQL，透過官方 SDK 啟動 MCP stdio 伺服器，並針對同一後端執行 Pi 工具 handler。它初始化隔離測試密碼、建立任務、驗證持久暫停／繼續狀態與覆蓋率、讀取明確標示的模擬發現，並檢查無效驗證、任務不存在與無效輸入。不使用模型／供應商或目標掃描。Go E2E 需原始碼簽出；平台 ZIP 含配接器單元測試，但 Go 後端僅有編譯執行檔。

在儲存庫根目錄，先建立名為 `scantool_adapter_*` 的**全新可拋棄**資料庫：



```sh
SCANTOOL_ADAPTER_E2E=1 \
SCANTOOL_TEST_DSN='postgres://user:password@127.0.0.1:5432/scantool_adapter_e2e?sslmode=disable' \
go test ./server -run '^TestAgentAdapterE2E$' -count=1 -v
```



測試主體在未設定 `SCANTOOL_ADAPTER_E2E=1` 時會略過；啟用後，若 `SCANTOOL_TEST_DSN` 未設定或為空白，也會略過。略過不代表完成 E2E 驗證。套件的資料庫保護檢查會在測試執行前拒絕與已設定的實際應用程式資料庫相同的 DSN。明確啟用並設定資料庫後，格式無效的 DSN、不符合 `scantool_adapter_*` 的資料庫名稱及無法連線的 PostgreSQL 都會導致失敗。測試不會以模擬物件取代真實相依項目。 GitHub Actions 以專用可拋棄 PostgreSQL 服務重複這些檢查。MCP 通訊協定測試證明共用介面相容，並不宣稱已執行付費 Claude／Codex／Pi 模型工作階段。
