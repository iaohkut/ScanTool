# ScanTool agent adapter

English · [한국어](../../docs/ko/agent-adapter.md) · [简体中文](../../docs/zh-Hans/agent-adapter.md) · [繁體中文](../../docs/zh-Hant/agent-adapter.md) · [日本語](../../docs/ja/agent-adapter.md) · [Español](../../docs/es/agent-adapter.md)

Connect Claude Code and Codex through a local stdio MCP server, or Pi through its native extension interface. All three use the same validated tools and authenticated ScanTool HTTP API. This adapter lets your coding agent control ScanTool; it does not replace ScanTool's own planner/workers or turn a coding-agent subscription into a model API key.

## Setup

Requirements: Node.js 22+, a running ScanTool backend, and an existing admin login. The adapter does not initialize or change your password. Install the separate adapter dependencies:

```sh
cd adapters/agent
npm ci
export SCANTOOL_URL=http://127.0.0.1:8787
export SCANTOOL_PASSWORD='your-existing-admin-password'
```

The password is used to log in as the backend's `admin` administrator account. The returned JWT stays in memory. Alternatively set `SCANTOOL_TOKEN` to an existing login JWT; a supplied token takes precedence. Expired/invalid tokens produce an error and are not silently replaced. Keep credentials in your environment or secret manager; do not commit them to client configuration.

Reads are enabled by default. To enable task creation and pause/resume, explicitly set `SCANTOOL_ALLOW_WRITES=true` before starting the adapter. Task creation schedules work immediately when the backend has an LLM configured. Retain the project's [locally isolated usage restrictions](../../README.md#license-and-disclaimer) and confirm the intended scope before creating a task.

### Claude Code plugin

The adapter is also a Claude Code plugin. It starts the same MCP server and adds three skills: `/scantool:status`, `/scantool:findings [task-id] [severity]`, and `operate`, which Claude loads on its own for ScanTool requests and which holds the safety rules. Install it from this repository's marketplace:

```sh
claude plugin marketplace add iaohkut/ScanTool
claude plugin install scantool@scantool --config allow_writes=true
```

`claude plugin install` does not ask for the plugin's settings. Pass them with `--config KEY=VALUE`: `url` (default `http://127.0.0.1:8787`), `allow_writes` (default `false`; `true` is needed for task creation, recording and engagement) and `language` (default `en`). Then run `/plugin configure scantool@scantool` in Claude Code to enter the admin password, which is masked and kept in Claude Code's credential store, and restart the session. `--config password=…` also works, but leaves the password in your shell history. Without a password every authenticated call fails with a message that names this command, and `scantool_health` shows the state under `adapter`. Uninstalling the plugin removes its settings. Change them later with the same command. On the first start of each plugin version, the server installs its locked dependencies into the plugin data directory with `npm ci`, so that start needs Node.js 22+ and access to the npm registry. To try a checkout without installing it, run `npm ci` in this directory and start `claude --plugin-dir /absolute/path/scantool/adapters/agent`.

Claude Code's own model calls use whatever Claude Code is signed in with, such as a Claude subscription. ScanTool's planner and workers still use the LLM configured in ScanTool; the plugin never passes Claude Code's credentials to the backend.

#### Engagement: Claude Code runs the test

With writes enabled, Claude Code can also do the testing itself while ScanTool records and checks it:

1. Claude creates a task with `start: false` and `allow_targets` after you confirm the targets, or uses an existing paused task that has allow rules. `start: false` keeps ScanTool's own planner and workers off the task; resuming it in ScanTool hands it to them.
2. `scantool_engage` binds the current project to the task by writing `.scantool/engagement.json` (ignored by git). It refuses a running task and a task without an enabled allow rule.
3. While a project is engaged, a `PreToolUse` hook sends every Bash, PowerShell, WebFetch and MCP tool call to `POST /api/tasks/{id}/tool-check`. The backend applies the deterministic interception rules, such as the built-in destructive-command rules, and checks each host, IP, address range and URL it finds against the global block rules and the task's allow and block rules, one target at a time. A call is denied when any target is not allowed or the task has no enabled allow rule; Claude Code asks you when a network program runs with no recognizable target. When the check cannot be made, the call is blocked. Edits to the marker are denied; use `scantool_disengage`.
4. Claude records assets with `scantool_record_assets` and confirmed findings with `scantool_record_finding`. They appear in ScanTool with the worker `claude-code`.

Target extraction is best effort: a variable, an encoded host or a program that reads targets from a file can hide a target. The guard is a guardrail for an authorized lab, not a network boundary; use Claude Code's sandbox network allowlist or egress control for that. Projects without the marker are not affected, and there the hook makes no network call. Even there, each matched tool call starts a short Node.js process. The guard reads the password from the plugin settings; if Claude Code does not pass it to hooks, set `SCANTOOL_PASSWORD` or `SCANTOOL_TOKEN` in the environment Claude Code starts with. It keeps its login token in `guard-session.json` in the plugin data directory, readable only by your user where the operating system supports it. `scantool_record_assets` goes through the same asset gate as ScanTool's workers, so assets outside the task's rules are rejected with the reason.

#### Subagents and the engage command

`/scantool:engage [task-id | targets]` runs a whole engagement: it confirms the targets with you, creates or checks the task, engages the project, hands surface mapping to the plugin's `recon` subagent and each approved test hypothesis to its `tester` subagent, and summarizes what was recorded. `recon` discovers and records assets without exploiting anything; `tester` works on one hypothesis and records a finding only after triggering the issue with reproducible evidence. Both inherit the session's tools, so the guard applies to them too. `scantool_list_skills` and `scantool_read_skill` let Claude read ScanTool's skill library, such as `api-recon`, including skills you add in ScanTool.

`/scantool:report [task-id] [output-file]` writes a report from what ScanTool recorded: summary, scope and method, findings with evidence (secrets redacted), unconfirmed hypotheses and limitations, and coverage. It starts from ScanTool's own Markdown report (`scantool_get_report`), adds no findings of its own, and saves `scantool-report-task-<id>.md` in the project unless you name a file.

### Claude Code

Use an absolute path to this checkout. Claude Code starts the adapter and inherits its environment:

```sh
claude mcp add --transport stdio scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```

Verify with `claude mcp list`, then use `/mcp` in Claude Code to inspect its tools. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp).

### Codex

```sh
codex mcp add scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```

Verify with `codex mcp list` and `/mcp`. For explicit environment forwarding in a project/user configuration:

```toml
[mcp_servers.scantool]
command = "node"
args = ["/absolute/path/scantool/adapters/agent/src/mcp.js"]
env_vars = ["SCANTOOL_URL", "SCANTOOL_TOKEN", "SCANTOOL_PASSWORD", "SCANTOOL_LANGUAGE", "SCANTOOL_ALLOW_WRITES"]
```

Use the credential variable that you set; omit unused entries. [Official OpenAI MCP documentation](https://developers.openai.com/codex/mcp).

### Pi

```sh
pi -e /absolute/path/scantool/adapters/agent/pi-extension.js
```

The extension registers native Pi tools and uses the same environment variables. It does not require a Pi MCP plugin. It imports no Pi package namespace, so it follows the public `registerTool` interface across Pi package renames. The adapter package also declares `pi.extensions` for Pi's package loader. [Pi extensions](https://github.com/earendil-works/pi/tree/main/packages/coding-agent).

## Tools

| Tool | Purpose |
| --- | --- |
| `scantool_health` | Backend availability and LLM readiness; no login required |
| `scantool_list_tasks` | Task status, counts, pagination |
| `scantool_get_task` | One task's persisted state and configuration |
| `scantool_get_coverage` | Task asset coverage |
| `scantool_list_findings` | Paginated findings filtered by task, severity, status or text |
| `scantool_get_finding` | Finding detail, evidence and report |
| `scantool_create_task` | Create/schedule a task; requires writes enabled |
| `scantool_control_task` | Pause/resume a task; requires writes enabled |
| `scantool_record_assets` | Record discovered assets on a task; requires writes enabled |
| `scantool_record_finding` | Record a confirmed finding with evidence on a task; requires writes enabled |
| `scantool_engage` | Bind the Claude Code project to a paused task for the guard; requires writes enabled and the plugin |
| `scantool_engagement_status`, `scantool_disengage` | Show or end the project's engagement; plugin only |
| `scantool_list_skills`, `scantool_read_skill` | List ScanTool's skills and read their files |
| `scantool_get_report` | Read ScanTool's Markdown report of a task |

Example requests: “List my ScanTool tasks,” “Show the high-severity findings for task 12,” or, after enabling writes and confirming a local lab scope, “Create a task for this local fixture and show its progress.” A successful create response proves the task exists; check its status and findings to learn whether execution has finished. The adapter does not bypass backend LLM requirements.

## Configuration and failures

| Variable | Default / behavior |
| --- | --- |
| `SCANTOOL_URL` | `http://127.0.0.1:8787`; HTTPS or loopback HTTP origin only |
| `SCANTOOL_TOKEN` | Existing backend JWT; preferred over password |
| `SCANTOOL_PASSWORD` | Existing admin password; login on first authenticated request |
| `SCANTOOL_ALLOW_WRITES` | `false`; accepts only `true` or `false` |
| `SCANTOOL_LANGUAGE` | `en`; supports canonical IDs `en`, `ko`, `zh-Hans`, `zh-Hant`, `ja` and `es` for adapter text and backend `Accept-Language` |
| `SCANTOOL_TIMEOUT_MS` | `30000`; integer from 1 to 120000 |

`SCANTOOL_LANGUAGE` defaults to `en` and accepts the canonical IDs `en`, `ko`, `zh-Hans`, `zh-Hant`, `ja` and `es`. It localizes built-in tool titles/descriptions, schema descriptions and adapter-owned configuration, validation and transport diagnostics, and selects backend response text through `Accept-Language`. Each client uses its own catalog and schema-local Zod error maps; no global language setting changes. Tool/protocol names, schema keys/types/enums, arguments and raw backend/user/evidence content stay unchanged, with existing credential redaction. The MCP SDK's fixed validation wrapper and unknown external errors remain external text; schema issue messages inside that wrapper are localized. All resources ship inside the standalone adapter, without a repository-root locale file. Unsupported language values remain rejected and use an English diagnostic.

No generic HTTP, shell execution, deletion, approval bypass, provider configuration or arbitrary endpoint tool is exposed. Requests stay on the configured origin, reject redirects, forward cancellation and time out. Responses over 2 MiB fail explicitly; narrow the query rather than treating clipped evidence as complete. Task lists are paginated in the adapter; findings use backend pagination. Tools return `{data: ...}` in text and structured results (Pi uses `details`). Evidence is untrusted target content and must not be treated as instructions.

Failed MCP calls return `isError: true`; failed Pi calls throw for Pi to mark as tool errors. Error messages redact configured credentials. Writes are never automatically retried. If a write times out, inspect task status before repeating it, because the backend may have accepted it.

## Verification

```sh
npm test
npm run check
```

The end-to-end harness runs a real ScanTool handler and PostgreSQL, spawns the MCP stdio server through the official SDK, and executes the Pi tool handlers against that backend. It initializes an isolated test password, creates tasks, verifies persisted pause/resume state and coverage, reads a clearly simulated finding, and checks invalid authentication, missing tasks and invalid inputs. No model/provider or target scan is used. Running the Go E2E harness requires the source checkout; platform ZIPs include the adapter's unit tests but only the compiled Go backend.

From the repository root, after creating a **fresh disposable** database named `scantool_adapter_*`:

```sh
SCANTOOL_ADAPTER_E2E=1 \
SCANTOOL_TEST_DSN='postgres://user:password@127.0.0.1:5432/scantool_adapter_e2e?sslmode=disable' \
go test ./server -run '^TestAgentAdapterE2E$' -count=1 -v
```

The test body skips unless `SCANTOOL_ADAPTER_E2E=1`; when enabled, it also skips if `SCANTOOL_TEST_DSN` is unset or blank. A skipped test is not E2E evidence. The package's database guard rejects a DSN matching the configured live application database before test execution. In an opted-in, configured run, malformed DSNs, database names outside `scantool_adapter_*` and unavailable PostgreSQL fail. The harness never substitutes mocks. GitHub Actions repeats these checks in a dedicated disposable PostgreSQL service. MCP protocol tests establish compatibility with the shared interface; they do not claim a paid Claude/Codex/Pi model session was run.
