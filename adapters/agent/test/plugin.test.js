import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ScanToolClient, configFromEnv } from "../src/client.js";
import { createTools } from "../src/tools.js";
import { clearUnsetOptions, fingerprint, prepareRuntime, runtimeFiles } from "../plugin/launch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, "../..");
const json = path => JSON.parse(readFileSync(path, "utf8"));

function frontmatter(path) {
  const text = readFileSync(path, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, "\n"));
  assert.ok(match, `${path} must start with YAML frontmatter`);
  const fields = Object.fromEntries(match[1].split("\n").filter(line => /^[a-z-]+:/.test(line))
    .map(line => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
  return { fields, body: text.slice(match[0].length) };
}

test("plugin manifest, MCP config and marketplace agree", () => {
  const manifest = json(join(root, ".claude-plugin/plugin.json"));
  assert.equal(manifest.name, "scantool");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  const mcp = json(join(root, ".mcp.json")).mcpServers.scantool;
  assert.equal(mcp.command, "node");
  assert.deepEqual(mcp.args, ["${CLAUDE_PLUGIN_ROOT}/plugin/launch.mjs"]);
  assert.ok(existsSync(join(root, "plugin/launch.mjs")));
  for (const value of Object.values(mcp.env)) {
    for (const [, key] of value.matchAll(/\$\{user_config\.([A-Za-z0-9_]+)\}/g)) {
      assert.ok(manifest.userConfig[key], `${key} is referenced but not declared in userConfig`);
    }
  }
  // The adapter reads exactly these variables (see README "Configuration and failures").
  assert.deepEqual(Object.keys(mcp.env).sort(),
    ["SCANTOOL_ALLOW_WRITES", "SCANTOOL_LANGUAGE", "SCANTOOL_PASSWORD", "SCANTOOL_URL"]);
  assert.equal(manifest.userConfig.password.sensitive, true);
  assert.equal(manifest.userConfig.allow_writes.default, false);
  // `options` needs Claude Code v2.1.271+; older versions refuse the whole plugin, so list values in text.
  assert.equal(manifest.userConfig.language.options, undefined);
  for (const language of ["en", "ko", "zh-Hans", "zh-Hant", "ja", "es"]) {
    assert.ok(manifest.userConfig.language.description.includes(language));
  }

  const market = json(join(repo, ".claude-plugin/marketplace.json"));
  const entry = market.plugins.find(plugin => plugin.name === manifest.name);
  assert.ok(entry, "marketplace lists the plugin");
  assert.match(entry.source, /^\.\/[^\\]*$/);
  assert.ok(!entry.source.includes(".."));
  assert.equal(resolve(repo, entry.source), root);
});

test("the guard hook covers network, shell, file and MCP tools and outlives its own watchdog", () => {
  const hooks = json(join(root, "hooks/hooks.json")).hooks.PreToolUse;
  assert.equal(hooks.length, 1);
  const matcher = new RegExp(hooks[0].matcher);
  for (const tool of ["Bash", "PowerShell", "Monitor", "WebFetch", "Write", "Edit", "MultiEdit", "NotebookEdit",
    "mcp__plugin_playwright_playwright__browser_navigate", "mcp__plugin_scantool_scantool__scantool_list_tasks"]) {
    assert.ok(matcher.test(tool), tool);
  }
  for (const tool of ["Read", "Grep", "Glob", "TodoWrite", "Agent", "BashOutput"]) assert.ok(!matcher.test(tool), tool);
  const [handler] = hooks[0].hooks;
  assert.equal(handler.type, "command");
  // Shell form: exec-form `args` is not known to every Claude Code version, and an ignored
  // `args` would start bare `node` and fail open.
  assert.equal(handler.args, undefined);
  assert.equal(handler.command, `node "${"$"}{CLAUDE_PLUGIN_ROOT}/plugin/guard.mjs"`);
  assert.ok(existsSync(join(root, "plugin/guard.mjs")));
  const watchdog = readFileSync(join(root, "plugin/guard.mjs"), "utf8").match(/REQUEST_TIMEOUT_MS = (\d+)/)[1] * 2 + 2000;
  assert.ok(handler.timeout * 1000 > watchdog, "the guard blocks on its own before Claude Code times the hook out");
});

test("plugin skills have descriptions and name only tools the adapter provides", () => {
  const client = new ScanToolClient(configFromEnv({ SCANTOOL_ALLOW_WRITES: "true", CLAUDE_PROJECT_DIR: tmpdir() }));
  const names = new Set(createTools(client).map(tool => tool.name));
  const skills = readdirSync(join(root, "skills"));
  assert.deepEqual(skills.sort(), ["engage", "findings", "operate", "report", "status"]);
  for (const skill of skills) {
    const { fields, body } = frontmatter(join(root, "skills", skill, "SKILL.md"));
    assert.ok(fields.description?.length > 20, `${skill} needs a description`);
    for (const [tool] of body.matchAll(/\bscantool_[a-z_]+\b/g)) {
      assert.ok(names.has(tool), `${skill} names unknown tool ${tool}`);
    }
  }
});

test("plugin subagents are named after their files and use only existing tools", () => {
  const client = new ScanToolClient(configFromEnv({ SCANTOOL_ALLOW_WRITES: "true", CLAUDE_PROJECT_DIR: tmpdir() }));
  const names = new Set(createTools(client).map(tool => tool.name));
  const agents = readdirSync(join(root, "agents")).sort();
  assert.deepEqual(agents, ["recon.md", "tester.md"]);
  for (const file of agents) {
    const { fields, body } = frontmatter(join(root, "agents", file));
    assert.equal(fields.name, file.replace(/\.md$/, ""));
    assert.ok(fields.description?.length > 40, `${file} needs a description Claude can route on`);
    // Agents inherit the session's tools so the guard and the plugin's MCP tools both apply.
    assert.equal(fields.tools, undefined);
    for (const [tool] of body.matchAll(/\bscantool_[a-z_]+\b/g)) assert.ok(names.has(tool), `${file} names unknown tool ${tool}`);
  }
  const engage = readFileSync(join(root, "skills/engage/SKILL.md"), "utf8");
  for (const agent of ["recon", "tester"]) assert.ok(engage.includes(`\`${agent}\` subagent`), `engage delegates to ${agent}`);
});

function fakeAdapter() {
  const dir = mkdtempSync(join(tmpdir(), "scantool-plugin-"));
  const adapter = join(dir, "adapter");
  for (const file of runtimeFiles(root)) {
    mkdirSync(dirname(join(adapter, file)), { recursive: true });
    cpSync(join(root, file), join(adapter, file));
  }
  return { dir, adapter, data: join(dir, "data") };
}

test("launcher installs once per version into the plugin data directory", t => {
  const { dir, adapter, data } = fakeAdapter();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const installs = [];
  const install = target => { installs.push(target); writeFileSync(join(target, "installed"), "yes"); };

  const first = prepareRuntime({ root: adapter, data, install });
  assert.equal(first, join(data, `runtime-${fingerprint(adapter)}`, "src", "mcp.js"));
  assert.ok(existsSync(first));
  assert.ok(existsSync(join(dirname(dirname(first)), "installed")));
  assert.equal(installs.length, 1);
  assert.ok(!installs[0].startsWith(dirname(dirname(first))), "installs into a staging directory first");

  assert.equal(prepareRuntime({ root: adapter, data, install }), first);
  assert.equal(installs.length, 1, "an unchanged version is not reinstalled");

  writeFileSync(join(adapter, "src", "mcp.js"), readFileSync(join(adapter, "src", "mcp.js"), "utf8") + "\n// changed\n");
  const second = prepareRuntime({ root: adapter, data, install });
  assert.notEqual(second, first);
  assert.equal(installs.length, 2);
  assert.deepEqual(readdirSync(data).filter(name => name.startsWith("runtime-")), [`runtime-${fingerprint(adapter)}`],
    "older runtimes are removed");
  assert.deepEqual(readdirSync(data).filter(name => name.startsWith("staging-")), []);
});

test("launcher leaves no runtime behind when installing fails, and runs a checkout in place", t => {
  const { dir, adapter, data } = fakeAdapter();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => prepareRuntime({ root: adapter, data, install: () => { throw new Error("offline"); } }), /offline/);
  assert.deepEqual(readdirSync(data), [], "a failed install is retried on the next start");
  assert.throws(() => prepareRuntime({ root: adapter, data: undefined }), /CLAUDE_PLUGIN_DATA/);

  mkdirSync(join(adapter, "node_modules", "@modelcontextprotocol", "sdk"), { recursive: true });
  assert.equal(prepareRuntime({ root: adapter, data, install: () => assert.fail("must not install") }),
    join(adapter, "src", "mcp.js"));
});

test("launcher drops placeholders of plugin options the user never set", () => {
  const env = { SCANTOOL_PASSWORD: "${user_config.password}", SCANTOOL_URL: "http://127.0.0.1:8787", OTHER: "${user_config.x}" };
  clearUnsetOptions(env);
  assert.deepEqual(env, { SCANTOOL_URL: "http://127.0.0.1:8787", OTHER: "${user_config.x}" });
});

test("launcher starts a working MCP server over stdio", async t => {
  const child = spawn(process.execPath, [join(root, "plugin/launch.mjs")], {
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLAUDE_"))), CLAUDE_PLUGIN_ROOT: root, SCANTOOL_URL: "http://127.0.0.1:9",
      SCANTOOL_PASSWORD: "${user_config.password}", SCANTOOL_ALLOW_WRITES: "false", SCANTOOL_LANGUAGE: "en" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let buffer = "";
  const replies = new Map();
  child.stdout.on("data", chunk => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      if (line.trim()) { const message = JSON.parse(line); replies.set(message.id, message); }
    }
  });
  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
  const reply = async id => {
    for (let i = 0; i < 200 && !replies.has(id); i++) await new Promise(r => setTimeout(r, 25));
    assert.ok(replies.has(id), `no reply to request ${id}`);
    return replies.get(id);
  };
  send({ jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "plugin-test", version: "1" } } });
  assert.ok((await reply(1)).result.serverInfo);
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = (await reply(2)).result.tools.map(tool => tool.name).sort();
  assert.deepEqual(names, ["scantool_get_coverage", "scantool_get_finding", "scantool_get_report", "scantool_get_task",
    "scantool_health", "scantool_list_findings", "scantool_list_skills", "scantool_list_tasks", "scantool_read_skill"]);
});
