#!/usr/bin/env node
// Starts the ScanTool MCP server from the Claude Code plugin.
//
// An installed plugin is a copy of this directory without node_modules, and
// Claude Code asks plugins to keep installed dependencies in CLAUDE_PLUGIN_DATA,
// not in the plugin root. The launcher therefore copies the adapter's runtime
// files into a directory under CLAUDE_PLUGIN_DATA named after their content
// hash, installs the locked production dependencies there once, and imports the
// server from that copy. A checkout that already has node_modules runs in place.
//
// stdout belongs to the MCP protocol, so every message here goes to stderr.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const READY = ".scantool-ready";

/** Files the server needs at runtime, relative to the adapter root, sorted. */
export function runtimeFiles(root) {
  const files = ["package.json", "package-lock.json"];
  const walk = dir => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  walk("src");
  return files.sort();
}

/** Content hash of the runtime files; it names the prepared runtime directory. */
export function fingerprint(root) {
  const hash = createHash("sha256");
  for (const file of runtimeFiles(root)) {
    hash.update(file).update("\0").update(readFileSync(join(root, file))).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

function npmInstall(dir) {
  // A fixed command with no outside input. It runs through the shell because
  // npm is a .cmd shim on Windows, which cannot be spawned directly.
  const result = spawnSync("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", {
    cwd: dir, stdio: ["ignore", process.stderr, process.stderr], shell: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ci failed with exit code ${result.status} in ${dir}`);
}

/**
 * Returns the server entry point to import. `install(dir)` installs dependencies
 * into dir; it is injectable for tests.
 */
export function prepareRuntime({ root, data, install = npmInstall }) {
  if (existsSync(join(root, "node_modules", "@modelcontextprotocol", "sdk"))) return join(root, "src", "mcp.js");
  if (!data) {
    throw new Error("ScanTool plugin: dependencies are not installed and CLAUDE_PLUGIN_DATA is not set. "
      + "Run `npm ci` in adapters/agent, or install the plugin through Claude Code.");
  }
  const id = fingerprint(root);
  const target = join(data, `runtime-${id}`);
  if (existsSync(join(target, READY))) return join(target, "src", "mcp.js");

  mkdirSync(data, { recursive: true });
  const staging = join(data, `staging-${id}-${process.pid}`);
  rmSync(staging, { recursive: true, force: true });
  try {
    for (const file of runtimeFiles(root)) {
      mkdirSync(dirname(join(staging, file)), { recursive: true });
      cpSync(join(root, file), join(staging, file));
    }
    console.error("ScanTool plugin: installing MCP server dependencies (first start of this version)…");
    install(staging);
    writeFileSync(join(staging, READY), `${id}\n`);
    try {
      renameSync(staging, target);
    } catch (error) {
      // Another session finished the same version first; use its copy.
      if (!existsSync(join(target, READY))) throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  removeOldRuntimes(data, target);
  return join(target, "src", "mcp.js");
}

function removeOldRuntimes(data, keep) {
  for (const entry of readdirSync(data, { withFileTypes: true })) {
    const path = join(data, entry.name);
    if (!entry.isDirectory() || path === keep || !entry.name.startsWith("runtime-")) continue;
    // A running session may still hold files open on Windows; try again next start.
    try { rmSync(path, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

/** Drops `${user_config.KEY}` text left in place when an optional value was never set. */
export function clearUnsetOptions(env) {
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("SCANTOOL_") && typeof value === "string" && /^\$\{user_config\.[A-Za-z0-9_]+\}$/.test(value)) {
      delete env[key];
    }
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const root = process.env.CLAUDE_PLUGIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), "..");
    clearUnsetOptions(process.env);
    const entry = prepareRuntime({ root: resolve(root), data: process.env.CLAUDE_PLUGIN_DATA });
    await import(pathToFileURL(entry).href);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

