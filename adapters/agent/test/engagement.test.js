import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScanToolClient, configFromEnv } from "../src/client.js";
import { markerPath, readEngagement, writeEngagement } from "../src/engagement.js";
import { createTools, executeTool } from "../src/tools.js";

// A fake backend that records requests and answers from a route table.
async function backend(t, routes) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : undefined, language: req.headers["accept-language"] });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/auth/login") return res.end(JSON.stringify({ token: "fixture-token" }));
    const route = routes[`${req.method} ${req.url}`];
    if (!route) { res.statusCode = 404; return res.end(JSON.stringify({ error: "not found" })); }
    res.statusCode = route.status || 200;
    if (route.raw !== undefined) { res.setHeader("Content-Type", "text/markdown; charset=utf-8"); return res.end(route.raw); }
    res.end(JSON.stringify(route.body));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

function tools(env) {
  return createTools(new ScanToolClient(configFromEnv({ SCANTOOL_PASSWORD: "fixture-password", ...env })));
}
const withoutLanguage = ({ language, ...request }) => request;
const named = (list, short) => list.find(tool => tool.name === `scantool_${short}`);

function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "scantool-project-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("create_task keeps its request body and can create an engagement task", async t => {
  const { url, requests } = await backend(t, { "POST /api/tasks": { status: 201, body: { id: "7" } } });
  const create = named(tools({ SCANTOOL_URL: url, SCANTOOL_ALLOW_WRITES: "true" }), "create_task");
  await executeTool(create, { description: "lab", goal: "find issues" });
  assert.deepEqual(requests.at(-1).body, { description: "lab", goal: "find issues", timeout_seconds: 600 },
    "requests without the new options are unchanged");
  await executeTool(create, { description: "lab", goal: "g", start: false,
    allow_targets: [{ kind: "exact_domain", pattern: "app.lab.internal" }, { kind: "cidr", pattern: "10.0.0.0/24" }] });
  assert.deepEqual(requests.at(-1).body, { description: "lab", goal: "g", timeout_seconds: 600, start: false,
    intercept_rules: [
      { enabled: true, action: "allow", kind: "exact_domain", pattern: "app.lab.internal", note: "Claude Code" },
      { enabled: true, action: "allow", kind: "cidr", pattern: "10.0.0.0/24", note: "Claude Code" },
    ] });
  await assert.rejects(executeTool(create, { description: "lab", goal: "g", allow_targets: [{ kind: "anything", pattern: "x" }] }));
});

test("record_finding and record_assets post to the task endpoints", async t => {
  const { url, requests } = await backend(t, {
    "POST /api/tasks/7/findings": { status: 201, body: { finding_id: "3" } },
    "POST /api/tasks/7/agent-assets": { body: { result: { results: [] } } },
  });
  const list = tools({ SCANTOOL_URL: url, SCANTOOL_ALLOW_WRITES: "true" });
  const finding = { task_id: "7", vulnclass: "sqli", name: "Login SQLi", severity: "high", summary: "Boolean-based", evidence: "' OR 1=1", asset_ids: [4] };
  assert.deepEqual((await executeTool(named(list, "record_finding"), finding)).structuredContent, { data: { finding_id: "3" } });
  assert.deepEqual(withoutLanguage(requests.at(-1)), { method: "POST", url: "/api/tasks/7/findings",
    body: { vulnclass: "sqli", name: "Login SQLi", severity: "high", summary: "Boolean-based", evidence: "' OR 1=1", asset_ids: [4] } });
  await assert.rejects(executeTool(named(list, "record_finding"), { ...finding, severity: "info" }));
  await assert.rejects(executeTool(named(list, "record_finding"), { ...finding, task_id: "../7" }));

  const assets = [{ type: "ip", ip: "10.0.0.5", open_ports: [{ port: 80, service: "http" }] }, { type: "service", url: "http://10.0.0.5/" }];
  await executeTool(named(list, "record_assets"), { task_id: "7", assets });
  assert.deepEqual(withoutLanguage(requests.at(-1)), { method: "POST", url: "/api/tasks/7/agent-assets", body: { assets } });
  await assert.rejects(executeTool(named(list, "record_assets"), { task_id: "7", assets: [] }));
  await assert.rejects(executeTool(named(list, "record_assets"), { task_id: "7", assets: [{ type: "ip", ip: "1.2.3.4", shell: "x" }] }));
});

test("engagement tools exist only inside a Claude Code project, and engage needs writes", t => {
  const dir = project(t);
  assert.equal(named(tools({ SCANTOOL_ALLOW_WRITES: "true" }), "engage"), undefined);
  const readOnly = tools({ CLAUDE_PROJECT_DIR: dir }).map(tool => tool.name);
  assert.ok(readOnly.includes("scantool_disengage") && readOnly.includes("scantool_engagement_status"));
  assert.ok(!readOnly.includes("scantool_engage"));
  assert.ok(named(tools({ CLAUDE_PROJECT_DIR: dir, SCANTOOL_ALLOW_WRITES: "true" }), "engage"));
});

test("engage refuses running tasks and tasks without allow rules, then writes a marker", async t => {
  const dir = project(t);
  const { url } = await backend(t, {
    "GET /api/tasks/1": { body: { id: "1", status: "running", paused: false } },
    "GET /api/tasks/2": { body: { id: "2", status: "created", paused: true } },
    "GET /api/tasks/2/intercept-rules": { body: { rules: [
      { enabled: false, action: "allow", kind: "exact_domain", pattern: "a.lab" },
      { enabled: true, action: "block", kind: "fuzzy_domain", pattern: ".gov" }] } },
    "GET /api/tasks/3": { body: { id: "3", status: "done", paused: false } },
    "GET /api/tasks/3/intercept-rules": { body: { rules: [{ enabled: true, action: "allow", kind: "cidr", pattern: "10.0.0.0/24" }] } },
  });
  const list = tools({ SCANTOOL_URL: url, SCANTOOL_ALLOW_WRITES: "true", CLAUDE_PROJECT_DIR: dir });
  await assert.rejects(executeTool(named(list, "engage"), { task_id: "1" }), /Task 1 is running/);
  await assert.rejects(executeTool(named(list, "engage"), { task_id: "2" }), /Task 2 has no enabled allow rule/);
  assert.equal(existsSync(markerPath(dir)), false);

  const engaged = (await executeTool(named(list, "engage"), { task_id: "3" })).structuredContent.data;
  assert.equal(engaged.task_id, "3");
  assert.deepEqual(engaged.allow_rules, [{ kind: "cidr", pattern: "10.0.0.0/24" }]);
  assert.equal(readEngagement(dir).task_id, "3");
  assert.equal(readEngagement(dir).origin, url);
  assert.equal(readFileSync(join(dir, ".scantool", ".gitignore"), "utf8"), "*\n");

  const status = (await executeTool(named(list, "engagement_status"), {})).structuredContent.data;
  assert.equal(status.engaged, true);
  assert.equal(status.task_id, "3");
  const ended = (await executeTool(named(list, "disengage"), {})).structuredContent.data;
  assert.deepEqual(ended, { engaged: false, previous_task_id: "3" });
  assert.deepEqual((await executeTool(named(list, "engagement_status"), {})).structuredContent.data, { engaged: false });
});

test("a damaged engagement marker is reported, never ignored", t => {
  const dir = project(t);
  writeEngagement(dir, { task_id: "5" });
  assert.equal(readEngagement(dir).task_id, "5");
  assert.throws(() => writeEngagement(dir, { task_id: "../x" }), /Invalid task ID/);
  const raw = markerPath(dir);
  rmSync(raw);
  assert.equal(readEngagement(dir), null);
  writeEngagement(dir, { task_id: "6" });
  // Simulate corruption.
  writeFileSync(raw, JSON.stringify({ task_id: "6; rm -rf /" }));
  assert.throws(() => readEngagement(dir), /Invalid ScanTool engagement marker/);
  // disengage is the way out of a damaged marker.
  const disengage = named(tools({ CLAUDE_PROJECT_DIR: dir }), "disengage");
  return executeTool(disengage, {}).then(result => {
    assert.deepEqual(result.structuredContent.data, { engaged: false, previous_task_id: null });
    assert.equal(existsSync(raw), false);
  });
});


test("ScanTool skills can be listed and read, without path traversal", async t => {
  const { url, requests } = await backend(t, {
    "GET /api/skills": { body: { skills: [{ name: "api-recon", description: "Inventory APIs", files: ["SKILL.md", "scripts/preload.js"], calls: 3, usage_agents: ["worker"] }] } },
    "GET /api/skills/api-recon/files/SKILL.md": { body: { content: "# API Recon", file: "SKILL.md" } },
    "GET /api/skills/api-recon/files/scripts/preload.js": { body: { content: "// hook", file: "scripts/preload.js" } },
  });
  const list = tools({ SCANTOOL_URL: url });
  assert.deepEqual((await executeTool(named(list, "list_skills"), {})).structuredContent.data,
    { skills: [{ name: "api-recon", description: "Inventory APIs", files: ["SKILL.md", "scripts/preload.js"] }] });
  assert.equal((await executeTool(named(list, "read_skill"), { name: "api-recon" })).structuredContent.data.content, "# API Recon");
  assert.equal((await executeTool(named(list, "read_skill"), { name: "api-recon", file: "scripts/preload.js" })).structuredContent.data.file,
    "scripts/preload.js");
  const before = requests.length;
  for (const args of [{ name: "../etc" }, { name: "a/b" }, { name: "api-recon", file: "../secret" }, { name: "api-recon", file: "/etc/passwd" },
    { name: "api-recon", file: "scripts\\x.js" }, { name: "api-recon", file: "a/../../b" }, { name: "api-recon", file: ".env" }]) {
    await assert.rejects(executeTool(named(list, "read_skill"), args), JSON.stringify(args));
  }
  assert.equal(requests.length, before, "rejected arguments never reach the backend");
});

test("get_report returns ScanTool's Markdown report in the client's language", async t => {
  const { url, requests } = await backend(t, {
    "GET /api/report?task=7": { raw: "# 보고서\n\n## Findings\n- SQLi" },
    "GET /api/report?task=8": { status: 404, body: { error: "no active task" } },
  });
  const report = named(tools({ SCANTOOL_URL: url, SCANTOOL_LANGUAGE: "ko" }), "get_report");
  assert.deepEqual((await executeTool(report, { task_id: "7" })).structuredContent.data,
    { task_id: "7", markdown: "# 보고서\n\n## Findings\n- SQLi" });
  assert.equal(requests.at(-1).language, "ko");
  await assert.rejects(executeTool(report, { task_id: "8" }), /404.*no active task/);
  await assert.rejects(executeTool(report, { task_id: "x" }));
});
