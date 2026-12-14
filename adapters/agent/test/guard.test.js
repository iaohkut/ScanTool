import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { writeEngagement } from "../src/engagement.js";

const guardPath = resolve(dirname(fileURLToPath(import.meta.url)), "../plugin/guard.mjs");
const jwt = (subject, seconds = 3600) => ["e30", Buffer.from(JSON.stringify({ sub: subject, exp: Math.floor(Date.now() / 1000) + seconds })).toString("base64url"), "sig"].join(".");

async function backend(t, decide) {
  const state = { logins: 0, checks: [], rejectTokens: new Set() };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/auth/login") {
      state.logins++;
      assert.deepEqual(JSON.parse(body), { username: "admin", password: "pw" });
      return res.end(JSON.stringify({ token: jwt(`login-${state.logins}`) }));
    }
    const token = (req.headers.authorization || "").replace("Bearer ", "");
    if (state.rejectTokens.has(token)) { res.statusCode = 401; return res.end(JSON.stringify({ error: "expired" })); }
    state.checks.push({ url: req.url, body: JSON.parse(body), token });
    res.end(JSON.stringify(decide(JSON.parse(body))));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, state };
}

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "scantool-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { project: join(root, "project"), data: join(root, "data") };
}

function cleanEnv(extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(SCANTOOL_|SCOPEWEAVER_|CLAUDE_)/.test(key)));
  return { ...env, ...extra };
}

function runGuard(event, env, rawInput) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [guardPath], { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", d => { stdout += d; });
    child.stderr.on("data", d => { stderr += d; });
    child.on("error", reject);
    child.on("close", code => resolveRun({ code, stdout, stderr, decision: stdout.trim() ? JSON.parse(stdout).hookSpecificOutput : null }));
    child.stdin.end(rawInput ?? JSON.stringify({ hook_event_name: "PreToolUse", ...event }));
  });
}

const bash = command => ({ tool_name: "Bash", tool_input: { command, description: "x" } });

test("without an engagement the guard is silent and makes no request", async t => {
  const { url, state } = await backend(t, () => assert.fail("no check expected"));
  const { project, data } = workspace(t);
  const env = cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_PASSWORD: "pw" });
  for (const event of [bash("curl https://anything.example.com"), { tool_name: "Write", tool_input: { file_path: join(project, ".scantool", "engagement.json") } }]) {
    const result = await runGuard(event, env);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
  }
  assert.equal((await runGuard(null, env, "not json")).code, 0, "unreadable input outside an engagement is ignored");
  assert.equal(state.logins + state.checks.length, 0);
});

test("an engaged project applies the backend decision for each call", async t => {
  const decisions = { "curl https://app.lab.internal/": { decision: "allow", targets: [] },
    "curl https://evil.example.net/": { decision: "deny", reason: "https://evil.example.net/: outside the allowlist" },
    "curl $T": { decision: "ask", reason: "no target could be identified" } };
  const { url, state } = await backend(t, body => decisions[body.tool_input.command]);
  const { project, data } = workspace(t);
  writeEngagement(project, { task_id: "5", origin: url });
  const env = cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_PASSWORD: "pw" });

  const allowed = await runGuard(bash("curl https://app.lab.internal/"), env);
  assert.deepEqual([allowed.code, allowed.stdout], [0, ""]);
  assert.deepEqual(state.checks[0].body, { tool_name: "Bash", tool_input: { command: "curl https://app.lab.internal/", description: "x" } });
  assert.equal(state.checks[0].url, "/api/tasks/5/tool-check");

  const denied = await runGuard(bash("curl https://evil.example.net/"), env);
  assert.equal(denied.code, 0);
  assert.equal(denied.decision.permissionDecision, "deny");
  assert.match(denied.decision.permissionDecisionReason, /ScanTool \(task 5\): https:\/\/evil\.example\.net\/: outside the allowlist/);

  const asked = await runGuard(bash("curl $T"), env);
  assert.equal(asked.decision.permissionDecision, "ask");

  assert.equal(state.logins, 1, "the session is cached between hook runs");
  assert.ok(existsSync(join(data, "guard-session.json")));
});

test("an expired cached session logs in again once", async t => {
  const { url, state } = await backend(t, () => ({ decision: "allow" }));
  const { project, data } = workspace(t);
  writeEngagement(project, { task_id: "5", origin: url });
  const env = cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_PASSWORD: "pw" });
  assert.equal((await runGuard(bash("ls"), env)).code, 0);
  state.rejectTokens.add(state.checks[0].token);
  const again = await runGuard(bash("ls"), env);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(state.logins, 2);
});

test("an engaged project fails closed", async t => {
  const { project, data } = workspace(t);
  writeEngagement(project, { task_id: "5", origin: "http://127.0.0.1:9" });
  const down = await runGuard(bash("curl https://app.lab.internal/"),
    cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_URL: "http://127.0.0.1:9", CLAUDE_PLUGIN_OPTION_PASSWORD: "pw" }));
  assert.equal(down.code, 2);
  assert.match(down.stderr, /could not check this call, so it was blocked/);

  const noPassword = await runGuard(bash("ls"), cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data }));
  assert.equal(noPassword.code, 2);
  assert.match(noPassword.stderr, /no ScanTool password/);

  const korean = await runGuard(bash("ls"), cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_OPTION_LANGUAGE: "ko" }));
  assert.equal(korean.code, 2);
  assert.match(korean.stderr, /차단했습니다/);

  const garbage = await runGuard(null, cleanEnv({ CLAUDE_PROJECT_DIR: project }), "not json");
  assert.equal(garbage.code, 2);
});

test("the engagement marker cannot be edited around the MCP tools, and local tools stay local", async t => {
  const { url, state } = await backend(t, () => ({ decision: "allow" }));
  const { project, data } = workspace(t);
  writeEngagement(project, { task_id: "5", origin: url });
  const env = cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_PASSWORD: "pw" });
  const marker = join(project, ".scantool", "engagement.json");
  for (const event of [
    { tool_name: "Write", tool_input: { file_path: marker, content: "{}" } },
    { tool_name: "Edit", tool_input: { file_path: marker.replaceAll("/", "\\"), old_string: "5", new_string: "6" } },
    bash("rm .scantool/engagement.json"),
    { tool_name: "PowerShell", tool_input: { command: "Remove-Item .scantool -Recurse" } },
  ]) {
    const result = await runGuard(event, env);
    assert.equal(result.decision?.permissionDecision, "deny", JSON.stringify(event));
    assert.match(result.decision.permissionDecisionReason, /scantool_disengage/);
  }
  for (const event of [
    { tool_name: "Write", tool_input: { file_path: join(project, "notes.md"), content: "x" } },
    { tool_name: "mcp__plugin_scantool_scantool__scantool_list_tasks", tool_input: {} },
  ]) {
    const result = await runGuard(event, env);
    assert.deepEqual([result.code, result.stdout], [0, ""]);
  }
  assert.equal(state.checks.length, 0, "marker protection and local tools need no backend call");
});

test("a damaged marker blocks tool calls but never the way out", async t => {
  const { project, data } = workspace(t);
  mkdirSync(join(project, ".scantool"), { recursive: true });
  writeFileSync(join(project, ".scantool", "engagement.json"), "{ not json");
  const env = cleanEnv({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_PASSWORD: "pw" });
  const bashCall = await runGuard(bash("ls"), env);
  assert.equal(bashCall.code, 2);
  for (const tool of ["mcp__plugin_scantool_scantool__scantool_disengage", "mcp__scantool__scantool_engagement_status"]) {
    const own = await runGuard({ tool_name: tool, tool_input: {} }, env);
    assert.deepEqual([own.code, own.stdout], [0, ""], tool);
  }
});
