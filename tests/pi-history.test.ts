import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Run } from "../server/runs.js";

const sample = [
  {
    type: "run.started",
    requestId: "66309834-997e-48b8-9023-0ee81dc90c5e",
    text: "sample",
    modelId: "alpha",
    model: "Alpha-model",
    piVersion: "1.6.0",
    tools: ["list_workspace", "read_text"],
  },
  { type: "tool.started", callId: "sample", name: "read_text", path: "README.md" },
  { type: "tool.finished", callId: "sample", name: "read_text", ok: true, summary: "marker", durationMs: 8 },
  { type: "text.final", messageId: "1", text: "marker" },
  { type: "run.finished", status: "completed" },
].map(
  (e, i) =>
    JSON.stringify({
      ...e,
      runId: "9d3d0010-db5f-4107-ab31-4935157d8d64",
      sessionId: "1d2c07b9-3137-44de-b29b-3d7edce27002",
      at: "2026-12-16T00:00:00.000Z",
      seq: i + 1,
    }) + "\n",
);

test("FE-016 AC9/10 · preserve V0 bytes, close interrupted history exactly once", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "CuaAgentRSI-pi-history-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "pi-history.jsonl");
  const hash = () => createHash("sha256").update(readFileSync(file)).digest("hex");
  writeFileSync(file, sample.join(""));
  const before = hash();
  t.diagnostic("V0 SHA-256 " + before);
  const run = Run.load(file);
  assert.deepEqual(run.start.runtime, { id: "pi", version: "1.6.0" });
  assert.equal(before, "a3971da77d4532e32ac38d8bd6c4b78984b2ab5e503de22701946bd424e3f52a");
  assert.equal(run.status, "completed");
  assert.equal(run.events.length, 5);
  assert.equal(hash(), before);
  writeFileSync(file, sample.slice(0, -1).join(""));
  assert.equal(Run.load(file).status, "interrupted");
  const recovered = hash();
  assert.equal(Run.load(file).events.length, 5);
  assert.equal(hash(), recovered);
});
