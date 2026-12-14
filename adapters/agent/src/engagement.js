// An engagement ties one Claude Code project to one ScanTool task. While its
// marker exists, the plugin's PreToolUse guard checks every network-capable tool
// call against that task's rules. Without a marker the guard stays silent, so the
// plugin never affects unrelated projects.
//
// This module uses only Node built-ins: the guard hook imports it from an
// installed plugin that has no node_modules.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MARKER_DIR = ".scantool";
export const MARKER_FILE = "engagement.json";
const TASK_ID = /^[1-9][0-9]{0,18}$/;

export function markerPath(projectDir) {
  return join(projectDir, MARKER_DIR, MARKER_FILE);
}

/** Returns the active engagement, null when none, and throws on a damaged marker. */
export function readEngagement(projectDir) {
  if (!projectDir) return null;
  const path = markerPath(projectDir);
  if (!existsSync(path)) return null;
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (!data || !TASK_ID.test(String(data.task_id))) throw new Error(`Invalid ScanTool engagement marker: ${path}`);
  return { ...data, task_id: String(data.task_id) };
}

export function writeEngagement(projectDir, engagement) {
  if (!TASK_ID.test(String(engagement.task_id))) throw new Error("Invalid task ID");
  mkdirSync(join(projectDir, MARKER_DIR), { recursive: true });
  // Keep the marker out of version control.
  writeFileSync(join(projectDir, MARKER_DIR, ".gitignore"), "*\n");
  writeFileSync(markerPath(projectDir), `${JSON.stringify({ ...engagement, task_id: String(engagement.task_id) }, null, 2)}\n`);
}

export function clearEngagement(projectDir) {
  rmSync(markerPath(projectDir), { force: true });
}
