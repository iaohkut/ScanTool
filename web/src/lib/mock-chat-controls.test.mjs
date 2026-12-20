import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

// Resolve the same aliases as Next.js while loading the real TypeScript mock client.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = specifier.startsWith("@/")
      ? new URL(`../${specifier.slice(2)}`, import.meta.url)
      : specifier.startsWith(".")
        ? new URL(specifier, context.parentURL)
        : null;
    if (url && !/\.[a-z]+$/i.test(url.pathname)) {
      for (const suffix of [".ts", "/index.ts"]) {
        const candidate = new URL(url.href + suffix);
        if (fs.existsSync(candidate)) return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
const { mockHandle } = await import("./mock/handler.ts");
hooks.deregister();

test("task chat controls return an idle session state, not the collection fallback", async () => {
  const state = await mockHandle("GET", "/tasks/t-acme-web/chat/controls?seg=2");
  assert.ok(!Array.isArray(state));
  assert.deepEqual(state.inputs, []);
  assert.equal(state.active, null);
  assert.equal(state.paused, false);
  assert.deepEqual(state.capabilities, { queue: true, steer: true });
  assert.deepEqual(state.session, { conversation_id: "0", task_id: "t-acme-web", exploration_id: "0", main_seg: 2 });
});

test("conversation chat controls bind the conversation session", async () => {
  const state = await mockHandle("GET", "/conversations/7/controls");
  assert.deepEqual(state.session, { conversation_id: "7", task_id: "0", exploration_id: "0", main_seg: 0 });
  assert.deepEqual(state.inputs, []);
});

test("the context view is a complete unobserved view", async () => {
  const view = await mockHandle("GET", "/tasks/t-acme-web/chat/controls/context?seg=0");
  assert.equal(view.source, "unobserved");
  assert.equal(view.estimated, true);
  for (const field of ["window", "used", "output_reserve", "headroom", "measured_input", "compression_count"]) {
    assert.equal(view[field], 0, field);
  }
  assert.deepEqual(view.categories, []);
});

test("attempt history is empty", async () => {
  assert.deepEqual(await mockHandle("GET", "/conversations/7/controls/attempts?turn_id=1"), { attempts: [] });
  assert.deepEqual(await mockHandle("GET", "/conversations/7/controls/attempts/9/activities?before=0"), {
    items: [],
    has_more: false,
  });
});

test("writes are refused with a demo notice instead of a fake success", async () => {
  for (const [method, path] of [
    ["POST", "/tasks/t-acme-web/chat/controls/inputs?seg=0"],
    ["POST", "/conversations/7/controls/pause"],
    ["DELETE", "/conversations/7/controls/inputs/1?expected_revision=0"],
  ]) {
    await assert.rejects(mockHandle(method, path), /demo mode/, `${method} ${path}`);
  }
});

test("other task and conversation routes are unchanged", async () => {
  const messages = await mockHandle("GET", "/conversations/1/messages");
  assert.ok(Array.isArray(messages.items));
});
