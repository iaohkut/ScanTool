#!/usr/bin/env node
// PreToolUse guard of the ScanTool Claude Code plugin.
//
// Without an engagement marker in the project (see src/engagement.js) the guard
// does nothing and makes no network call, so it never affects other projects.
// While a project is engaged with a task, it:
//   - denies edits or shell commands that touch the marker itself;
//   - sends every other shell, web and MCP tool call to the task's
//     /api/tasks/{id}/tool-check endpoint and applies its allow/ask/deny answer.
// When the check cannot be made (backend down, bad credentials, timeout,
// unexpected error) the call is blocked with exit code 2: an engaged project
// fails closed. This works on Claude Code versions without `onFailure`.
//
// The guard uses only Node built-ins and the adapter's own dependency-free
// modules, because an installed plugin has no node_modules next to it.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ScanToolClient, configFromEnv } from "../src/client.js";
import { MARKER_DIR, readEngagement } from "../src/engagement.js";
import { SUPPORTED_LANGUAGES, translator } from "../src/messages.js";

const FILE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell", "Monitor"]);
// The plugin's own MCP server talks only to the configured ScanTool backend.
const OWN_TOOL = /^mcp__(?:plugin_scantool_)?scantool__/;
const REQUEST_TIMEOUT_MS = 8000;
const SESSION_FILE = "guard-session.json";

const deny = reason => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
const ask = reason => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } });

function tokenExpiry(token) {
  try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).exp * 1000 || 0; }
  catch { return 0; }
}

function readSession(dataDir, origin) {
  if (!dataDir) return "";
  try {
    const session = JSON.parse(readFileSync(join(dataDir, SESSION_FILE), "utf8"));
    if (session.origin === origin && typeof session.token === "string" && tokenExpiry(session.token) > Date.now() + 60_000) {
      return session.token;
    }
  } catch { /* no usable session */ }
  return "";
}

function writeSession(dataDir, origin, token) {
  if (!dataDir || !token) return;
  try {
    mkdirSync(dataDir, { recursive: true });
    const path = join(dataDir, SESSION_FILE);
    writeFileSync(path, JSON.stringify({ origin, token }), { mode: 0o600 });
    chmodSync(path, 0o600);
  } catch { /* caching is an optimization */ }
}

/**
 * Decides one hook event. Returns { output } with an optional JSON decision for
 * stdout, or { block } with a message for exit code 2.
 */
export async function decide(event, env) {
  const projectDir = env.CLAUDE_PROJECT_DIR || event.cwd || "";
  const language = SUPPORTED_LANGUAGES.includes(env.CLAUDE_PLUGIN_OPTION_LANGUAGE) ? env.CLAUDE_PLUGIN_OPTION_LANGUAGE : "en";
  const t = translator(language);
  const tool = String(event.tool_name || "");
  // The plugin's own tools are always allowed, before the marker is read: a damaged
  // marker must not block scantool_disengage, the way out of it.
  if (OWN_TOOL.test(tool)) return { output: null };
  let engagement;
  try { engagement = readEngagement(projectDir); }
  catch (error) { return { block: t("guard.unavailable", { detail: error.message }) }; }
  if (!engagement) return { output: null };

  const input = event.tool_input && typeof event.tool_input === "object" ? event.tool_input : {};
  if (FILE_TOOLS.has(tool)) {
    const path = String(input.file_path || input.notebook_path || "").replaceAll("\\", "/");
    return { output: path.includes(`/${MARKER_DIR}/`) ? deny(t("guard.marker")) : null };
  }
  if (SHELL_TOOLS.has(tool) && String(input.command || "").includes(MARKER_DIR)) return { output: deny(t("guard.marker")) };

  const baseEnv = {
    SCANTOOL_URL: env.CLAUDE_PLUGIN_OPTION_URL || env.SCANTOOL_URL || engagement.origin,
    SCANTOOL_LANGUAGE: language, SCANTOOL_TIMEOUT_MS: String(REQUEST_TIMEOUT_MS),
  };
  const password = env.CLAUDE_PLUGIN_OPTION_PASSWORD || env.SCANTOOL_PASSWORD || "";
  const fixedToken = env.SCANTOOL_TOKEN || "";
  let config;
  try { config = configFromEnv({ ...baseEnv, SCANTOOL_PASSWORD: password }); }
  catch (error) { return { block: t("guard.unavailable", { detail: error.message }) }; }
  if (!password && !fixedToken) return { block: t("guard.unavailable", { detail: t("guard.credentials") }) };

  const origin = config.baseURL.origin;
  const dataDir = env.CLAUDE_PLUGIN_DATA || "";
  const cached = fixedToken ? "" : readSession(dataDir, origin);
  const body = { tool_name: tool, tool_input: input };
  const path = `/api/tasks/${engagement.task_id}/tool-check`;
  const attempt = async token => {
    const client = new ScanToolClient({ ...config, token });
    const result = await client.request(path, { method: "POST", body });
    if (!fixedToken) writeSession(dataDir, origin, client.token);
    return result;
  };
  let result;
  try {
    try { result = await attempt(fixedToken || cached); }
    catch (error) {
      // A cached session may have expired or been revoked: log in once more.
      if (!cached) throw error;
      rmSync(join(dataDir, SESSION_FILE), { force: true });
      result = await attempt("");
    }
  } catch (error) {
    return { block: t("guard.unavailable", { detail: error.message }) };
  }
  const reason = `ScanTool (task ${engagement.task_id}): ${result.reason || result.decision}`;
  if (result.decision === "allow") return { output: null };
  if (result.decision === "ask") return { output: ask(reason) };
  if (result.decision === "deny") return { output: deny(reason) };
  return { block: t("guard.unavailable", { detail: `unexpected decision ${JSON.stringify(result.decision)}` }) };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  // Stay inside the hook timeout so a slow check still ends in a block, not a pass.
  const watchdog = setTimeout(() => {
    process.stderr.write("ScanTool guard timed out; the call was blocked.\n");
    process.exit(2);
  }, REQUEST_TIMEOUT_MS * 2 + 2000);
  try {
    let event;
    try { event = JSON.parse(await readStdin()); }
    catch (error) {
      // Unreadable input only matters in an engaged project; elsewhere stay silent.
      let engaged = true;
      try { engaged = Boolean(readEngagement(process.env.CLAUDE_PROJECT_DIR || "")); } catch { /* damaged marker */ }
      if (!engaged) process.exit(0);
      throw error;
    }
    const result = await decide(event, process.env);
    clearTimeout(watchdog);
    if (result.block) {
      process.stderr.write(`${result.block}\n`);
      process.exitCode = 2;
    } else if (result.output) {
      process.stdout.write(`${JSON.stringify(result.output)}\n`);
    }
  } catch (error) {
    clearTimeout(watchdog);
    process.stderr.write(`ScanTool guard failed; the call was blocked: ${error.message}\n`);
    process.exitCode = 2;
  }
}
