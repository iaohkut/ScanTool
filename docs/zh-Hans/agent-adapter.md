[English](../../adapters/agent/README.md) · [한국어](../ko/agent-adapter.md) · 简体中文 · [繁體中文](../zh-Hant/agent-adapter.md) · [日本語](../ja/agent-adapter.md) · [Español](../es/agent-adapter.md)

<a id="scantool-agent-adapter"></a>

# ScanTool 智能体适配器

各语言版本请见本页上方导览。

Claude Code 与 Codex 通过本地 stdio MCP 服务器连接，Pi 通过原生扩展界面连接。三者使用相同经验证工具与已验证的 ScanTool HTTP API。此适配器让编程智能体控制 ScanTool，不取代其规划器／工作智能体，也不会将编程智能体订阅转为模型 API 密钥。

<a id="setup"></a>

## 配置

需求：Node.js 22+、运行中的 ScanTool 后端与既有管理员登录。适配器不会初始化或变更密码。安装独立适配器依赖包：



```sh
cd adapters/agent
npm ci
export SCANTOOL_URL=http://127.0.0.1:8787
export SCANTOOL_PASSWORD='your-existing-admin-password'
```



密码用于登录后端既有的 `admin` 管理员帐号，返回 JWT 仅保留在内存。亦可将 `SCANTOOL_TOKEN` 设为既有登录 JWT；提供的令牌优先。过期／无效令牌会明确报错，不会默默替换。凭证请存于环境或秘密管理工具，勿提交至客户端配置。

默认启用读取。若要创建任务与暂停／继续，启动适配器前须明确设 `SCANTOOL_ALLOW_WRITES=true`。后端已配置 LLM 时，创建任务会立即排程工作。请遵守专案[本地隔离使用限制](../../README.zh-Hans.md#license-and-disclaimer)，创建任务前确认预期范围。

<a id="claude-code"></a>

### Claude Code 插件

适配器也可以作为 Claude Code 插件使用。它启动同一个 MCP 服务器，并添加三个技能：`/scantool:status`、`/scantool:findings [task-id] [severity]`，以及 `operate`——Claude 在处理 ScanTool 请求时会自行加载它，其中包含安全规则。从本仓库的市场安装：

```sh
claude plugin marketplace add iaohkut/ScanTool
claude plugin install scantool@scantool --config allow_writes=true
```

`claude plugin install` 不会询问插件设置。请用 `--config KEY=VALUE` 传入：`url`（默认 `http://127.0.0.1:8787`）、`allow_writes`（默认 `false`；创建任务、记录和测试关联需要 `true`）和 `language`（默认 `en`）。然后在 Claude Code 中运行 `/plugin configure scantool@scantool` 输入管理员密码（输入会被遮蔽，并保存在 Claude Code 的凭据存储中），再重新启动会话。`--config password=…` 也可用，但密码会留在 shell 历史中。没有密码时，所有需要认证的调用都会失败，错误信息会给出这条命令；`scantool_health` 的 `adapter` 会显示当前状态。卸载插件会删除其设置。之后可用同一命令修改。每个插件版本首次启动时，服务器会用 `npm ci` 将锁定的依赖安装到插件数据目录，因此这次启动需要 Node.js 22+ 并能访问 npm 仓库。若不安装而直接试用检出的代码，请在此目录运行 `npm ci`，再以 `claude --plugin-dir /absolute/path/scantool/adapters/agent` 启动。

Claude Code 自身的模型调用使用 Claude Code 当前登录的账户（例如 Claude 订阅）。ScanTool 的 planner 和 worker 仍使用 ScanTool 中配置的 LLM；插件不会把 Claude Code 的凭据传给后端。

#### 测试关联：由 Claude Code 执行测试

启用写入后，也可以让 Claude Code 亲自执行测试，由 ScanTool 记录并检查：

1. 你确认目标后，Claude 以 `start: false` 和 `allow_targets` 创建任务，或使用已有允许规则的已暂停任务。`start: false` 使 ScanTool 自身的 planner 与 worker 不执行该任务；在 ScanTool 中恢复任务会将其交给它们。
2. `scantool_engage` 写入 `.scantool/engagement.json`（已被 git 忽略），将当前项目关联到任务。它会拒绝正在运行的任务和没有已启用允许规则的任务。
3. 项目处于关联状态时，`PreToolUse` 钩子会把每个 Bash、PowerShell、WebFetch 和 MCP 工具调用发送到 `POST /api/tasks/{id}/tool-check`。后端应用确定性的拦截规则（例如内置的破坏性命令规则），并将找到的每个主机、IP、地址范围和 URL 逐一对照全局阻止规则以及任务的允许与阻止规则进行检查。只要有任一目标不被允许，或任务没有已启用的允许规则，调用即被拒绝；网络程序在没有可识别目标的情况下运行时，Claude Code 会询问你。无法完成检查时，调用会被阻止。对标记文件的编辑会被拒绝，请使用 `scantool_disengage`。
4. Claude 用 `scantool_record_assets` 记录资产，用 `scantool_record_finding` 记录已确认的发现。它们在 ScanTool 中显示为 worker `claude-code`。

目标提取只能尽力而为：变量、编码后的主机名或从文件读取目标的程序都可能隐藏目标。守卫是用于已授权实验环境的防护措施，而不是网络边界；如需边界，请使用 Claude Code 沙箱的网络允许列表或出站流量控制。没有标记的项目不受影响，钩子在那里也不会发起网络调用。即便如此，每个匹配的工具调用仍会启动一个短暂的 Node.js 进程。守卫从插件设置读取密码；如果 Claude Code 没有把密码传给钩子，请在启动 Claude Code 的环境中设置 `SCANTOOL_PASSWORD` 或 `SCANTOOL_TOKEN`。它把登录令牌保存在插件数据目录的 `guard-session.json` 中，在操作系统支持时仅当前用户可读。`scantool_record_assets` 与 ScanTool 的 worker 经过同一资产闸门，因此任务规则之外的资产会连同原因被拒绝。

#### 子智能体与 engage 命令

`/scantool:engage [task-id | targets]` 会执行整个测试关联：与你确认目标，创建或检查任务，关联项目，将攻击面梳理交给插件的 `recon` 子智能体，将每个获批的测试假设逐一交给 `tester` 子智能体，并汇总已记录的内容。`recon` 只发现并记录资产，不做任何利用；`tester` 只处理一个假设，且只有在以可复现的证据实际触发问题后才记录发现。两者都继承会话的工具，因此守卫同样适用于它们。`scantool_list_skills` 与 `scantool_read_skill` 让 Claude 读取 ScanTool 的技能库（例如 `api-recon`），包括你在 ScanTool 中添加的技能。

`/scantool:report [task-id] [output-file]` 根据 ScanTool 已记录的内容撰写报告：摘要、范围与方法、附证据的发现（已隐去机密信息）、未确认的假设与局限，以及覆盖率。它以 ScanTool 自身的 Markdown 报告（`scantool_get_report`）为基础，不会自行添加发现；若未指定文件，则在项目中保存为 `scantool-report-task-<id>.md`。

### Claude Code

请使用此签出目录的绝对路径。Claude Code 会启动适配器并继承环境：



```sh
claude mcp add --transport stdio scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```



以 `claude mcp list` 验证，再于 Claude Code 用 `/mcp` 检视工具。[Claude Code MCP 文件](https://code.claude.com/docs/en/mcp)。

<a id="codex"></a>

### Codex



```sh
codex mcp add scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```



以 `codex mcp list` 与 `/mcp` 验证。若要在专案／用户配置中明确转发环境：



```toml
[mcp_servers.scantool]
command = "node"
args = ["/absolute/path/scantool/adapters/agent/src/mcp.js"]
env_vars = ["SCANTOOL_URL", "SCANTOOL_TOKEN", "SCANTOOL_PASSWORD", "SCANTOOL_LANGUAGE", "SCANTOOL_ALLOW_WRITES"]
```



使用您已配置的凭证变量，省略未使用项目。[OpenAI 官方 MCP 文件](https://developers.openai.com/codex/mcp)。

<a id="pi"></a>

### Pi



```sh
pi -e /absolute/path/scantool/adapters/agent/pi-extension.js
```



扩展功能注册原生 Pi 工具并使用相同环境变量，无须 Pi MCP 外挂。它不导入 Pi 包命名空间，因此可在 Pi 包更名时继续遵循公开 `registerTool` 界面。适配器包也声明 `pi.extensions` 供 Pi 包加载器使用。[Pi 扩展功能](https://github.com/earendil-works/pi/tree/main/packages/coding-agent)。

<a id="tools"></a>

## 工具

| 工具 | 用途 |
| --- | --- |
| `scantool_health` | 后端可用性与 LLM 就绪状态；无须登录 |
| `scantool_list_tasks` | 任务状态、计数、分页 |
| `scantool_get_task` | 单一任务的持久状态与配置 |
| `scantool_get_coverage` | 任务资产覆盖率 |
| `scantool_list_findings` | 依任务、严重度、状态或文字筛选并分页的发现 |
| `scantool_get_finding` | 发现详情、证据与报告 |
| `scantool_create_task` | 创建／排程任务；需启用写入 |
| `scantool_control_task` | 暂停／继续任务；需启用写入 |
| `scantool_record_assets` | 将发现的资产记录到任务；需启用写入 |
| `scantool_record_finding` | 将已确认的发现连同证据记录到任务；需启用写入 |
| `scantool_engage` | 为守卫将 Claude Code 项目关联到已暂停的任务；需启用写入并使用插件 |
| `scantool_engagement_status`、`scantool_disengage` | 查看或结束项目的测试关联；仅限插件 |
| `scantool_list_skills`、`scantool_read_skill` | 列出 ScanTool 技能并读取其文件 |
| `scantool_get_report` | 读取任务的 ScanTool Markdown 报告 |

请求示例：「列出我的 ScanTool 任务」、「显示任务 12 的高严重度发现」，或在启用写入并确认本地实验室范围后：「为此本地测试数据创建任务并显示进度」。创建成功仅证明任务存在；是否运行完成须检查状态与发现。适配器不会略过后端 LLM 需求。

<a id="configuration-and-failures"></a>

## 配置与失败

| 变量 | 默认／行为 |
| --- | --- |
| `SCANTOOL_URL` | `http://127.0.0.1:8787`；仅允许 HTTPS 或环回 HTTP 来源 |
| `SCANTOOL_TOKEN` | 既有后端 JWT；优先于密码 |
| `SCANTOOL_PASSWORD` | 既有管理员密码；首次需验证的请求时登录 |
| `SCANTOOL_ALLOW_WRITES` | `false`；仅接受 `true` 或 `false` |
| `SCANTOOL_LANGUAGE` | `en`；支持标准 ID `en`、`ko`、`zh-Hans`、`zh-Hant`、`ja`、`es`，用于适配器文本及后端 `Accept-Language` |
| `SCANTOOL_TIMEOUT_MS` | `30000`；1 至 120000 的整数 |

`SCANTOOL_LANGUAGE` 默认为 `en`，接受标准 ID `en`、`ko`、`zh-Hans`、`zh-Hant`、`ja`、`es`。它会翻译内置工具的标题与说明、模式说明，以及适配器自身的配置、验证和传输诊断，并通过 `Accept-Language` 选择后端响应语言。每个客户端使用独立的目录和模式级 Zod 错误映射，不会更改全局语言设置。工具／协议名称、模式键／类型／枚举值、参数及后端／用户／证据原文保持不变，并保留现有凭据遮蔽处理。MCP SDK 固定的验证错误外层文字和未知外部错误仍作为外部文本保留；其中的模式错误消息会翻译。所有资源都随独立适配器提供，无需仓库根目录的语言文件。不支持的语言值仍会被拒绝，并使用英文诊断。

不公开通用 HTTP、shell 运行、删除、略过审批、供应商配置或任意端点工具。请求限制于配置来源，拒绝重新导向、转发取消并设逾时。响应超过 2 MiB 时明确失败；请缩小查询，勿将截断证据当作完整数据。适配器对任务清单分页；发现采后端分页。工具在文字及结构结果传回 `{data: ...}`（Pi 使用 `details`）。证据为不受信任的目标内容，不得当作指示。

MCP 呼叫失败传回 `isError: true`；Pi 呼叫失败则掷出例外，由 Pi 标记工具错误。错误消息遮蔽已配置凭证。写入绝不自动重试；若写入逾时，请先检查任务状态再重试，因后端可能已接受请求。

<a id="verification"></a>

## 验证



```sh
npm test
npm run check
```



端对端测试架构运行真实 ScanTool handler 与 PostgreSQL，通过官方 SDK 启动 MCP stdio 服务器，并针对同一后端运行 Pi 工具 handler。它初始化隔离测试密码、创建任务、验证持久暂停／继续状态与覆盖率、读取明确标示的模拟发现，并检查无效验证、任务不存在与无效输入。不使用模型／供应商或目标扫描。Go E2E 需源代码签出；平台 ZIP 含适配器单元测试，但 Go 后端仅有编译可执行文件。

在仓库根目录，先创建名为 `scantool_adapter_*` 的**全新可抛弃**数据库：



```sh
SCANTOOL_ADAPTER_E2E=1 \
SCANTOOL_TEST_DSN='postgres://user:password@127.0.0.1:5432/scantool_adapter_e2e?sslmode=disable' \
go test ./server -run '^TestAgentAdapterE2E$' -count=1 -v
```



测试主体在未设置 `SCANTOOL_ADAPTER_E2E=1` 时会跳过；启用后，若 `SCANTOOL_TEST_DSN` 未设置或为空白，也会跳过。跳过不代表完成 E2E 验证。包的数据库保护检查会在测试执行前拒绝与已配置的实际应用数据库相同的 DSN。明确启用并配置数据库后，格式无效的 DSN、不符合 `scantool_adapter_*` 的数据库名称及无法连接的 PostgreSQL 都会导致失败。测试不会用模拟对象替代真实依赖。 GitHub Actions 以专用可抛弃 PostgreSQL 服务重复这些检查。MCP 协议测试证明共用界面兼容，并不宣称已运行付费 Claude／Codex／Pi 模型会话。
