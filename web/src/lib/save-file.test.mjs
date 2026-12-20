import { chooseSaveTarget, fileStamp, markdownBlob, markdownFileType, saveToTarget } from "./save-file.ts";
import assert from "node:assert/strict";
import test from "node:test";

const markdown = { description: "Markdown file", mime: "text/markdown", extensions: [".md"] };

function pickerHost({ name = "chosen.md", error } = {}) {
  const calls = { options: [], written: [], closed: 0, aborted: 0 };
  const host = {
    showSaveFilePicker: async (options) => {
      calls.options.push(options);
      if (error) throw error;
      return {
        name,
        createWritable: async () => ({
          write: async (blob) => {
            calls.written.push(await blob.text());
          },
          close: async () => {
            calls.closed++;
          },
          abort: async () => {
            calls.aborted++;
          },
        }),
      };
    },
  };
  return { host, calls };
}

test("asks where to save with the suggested name, the remembered folder id and the file type", async () => {
  const { host, calls } = pickerHost({ name: "my-report.md" });
  const target = await chooseSaveTarget("task-7-findings.md", { id: "scantool-findings-md", type: markdown }, host);
  assert.equal(target.kind, "picker");
  assert.equal(target.name, "my-report.md");
  assert.deepEqual(calls.options, [
    {
      suggestedName: "task-7-findings.md",
      id: "scantool-findings-md",
      types: [{ description: "Markdown file", accept: { "text/markdown": [".md"] } }],
    },
  ]);
  await saveToTarget(target, new Blob(["# Findings\n"]));
  assert.deepEqual(calls.written, ["# Findings\n"]);
  assert.equal(calls.closed, 1);
});

test("a cancelled dialog saves nothing", async () => {
  const { host } = pickerHost({ error: Object.assign(new Error("cancelled"), { name: "AbortError" }) });
  assert.equal(await chooseSaveTarget("a.md", {}, host), null);
});

test("browsers without the picker, or refusing it, fall back to a download", async () => {
  assert.deepEqual(await chooseSaveTarget("a.md", {}, {}), { kind: "download", name: "a.md" });
  const { host } = pickerHost({ error: Object.assign(new Error("no activation"), { name: "SecurityError" }) });
  assert.deepEqual(await chooseSaveTarget("a.md", {}, host), { kind: "download", name: "a.md" });
});

test("a failed write aborts the file and reports the error", async () => {
  const calls = { aborted: 0 };
  const host = {
    showSaveFilePicker: async () => ({
      name: "x.md",
      createWritable: async () => ({
        write: async () => {
          throw new Error("disk full");
        },
        close: async () => undefined,
        abort: async () => {
          calls.aborted++;
        },
      }),
    }),
  };
  const target = await chooseSaveTarget("x.md", {}, host);
  await assert.rejects(saveToTarget(target, new Blob(["x"])), /disk full/);
  assert.equal(calls.aborted, 1);
});

test("the download fallback clicks a link with the file name", async () => {
  const clicked = [];
  const body = { appendChild: () => undefined };
  const doc = {
    body,
    createElement: () => ({
      click() {
        clicked.push({ href: this.href, download: this.download });
      },
      remove: () => undefined,
    }),
  };
  await saveToTarget({ kind: "download", name: "task-1.md" }, new Blob(["x"]), doc);
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0].download, "task-1.md");
  assert.match(clicked[0].href, /^blob:/);
});

test("file stamps use local time without separators a file system rejects", () => {
  assert.equal(fileStamp(new Date(2026, 0, 2, 3, 4, 5)), "20260102-030405");
});

test("a Markdown file holds exactly the copied text: UTF-8, no byte order mark, line endings kept", async () => {
  const text = "# Báo cáo 报告\r\n\n- `curl -s 'http://lab.internal/?q=1'`\n😀 \t end";
  const blob = markdownBlob(text);
  assert.equal(blob.type, "text/markdown;charset=utf-8");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(bytes, new TextEncoder().encode(text));
  assert.notDeepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(await blob.text(), text);
});

test("the save dialog offers .md files", () => {
  assert.deepEqual(markdownFileType("Markdown file"), {
    description: "Markdown file",
    mime: "text/markdown",
    extensions: [".md"],
  });
});
