import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fixture } from "./fixture.js";

test(
  "FE-016 · Pi → DSH → Pi, pending approvals, service restart and damaged binding",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture();
    t.after(f.close);
    const post = async (path: string, body: object = {}) =>
      fetch(f.url + "/api" + path, {
        method: "POST",
        headers: { "content-type": "application/json", connection: "close" },
        body: JSON.stringify(body),
      });
    const create = async () =>
      (await (await post("/sessions")).json()) as { sessionId: string; runtime: string };
    const submit = async (room: string, text: string, requestId = randomUUID()) => {
      const r = await post("/sessions/" + room + "/runs", { text, modelId: "alpha", requestId });
      assert.equal(r.status, 202);
      return (await r.json()).runId as string;
    };
    const replay = async (id: string) =>
      await (
        await fetch(f.url + "/api/runs/" + id + "/events", {
          headers: { connection: "close" },
          signal: AbortSignal.timeout(20000),
        })
      ).text();
    const old = await create();
    const first = await submit(old.sessionId, "remember 357904");
    await replay(first);
    const file = join(f.config.data, "runs", first + ".jsonl");
    const bytes = readFileSync(file);
    await f.restart(true, "dsh");
    assert.equal((await create()).runtime, "dsh");
    await replay(await submit(old.sessionId, "recall"));
    assert.match(JSON.stringify(f.requests.at(-1)), /357904/);
    assert.equal(f.requests.at(-1)?.tools.length, 2);
    const current = await create();
    const requestId = randomUUID();
    const run = await submit(current.sessionId, "native-file", requestId);
    assert.equal(await submit(current.sessionId, "native-file", requestId), run);
    const records = () =>
      readFileSync(join(f.config.data, "runs", run + ".jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    let approval;
    for (let tries = 0; tries < 300 && !approval; tries++) {
      await delay(50);
      approval = records().find((e) => e.type === "approval.requested");
    }
    assert.ok(approval);
    const path = "/runs/" + run + "/approvals/" + approval.approvalId;
    assert.equal((await post(path, { decision: "allow-once", command: "npm test" })).status, 400);
    assert.equal((await post(path.replace(run, first), { decision: "allow-once" })).status, 404);
    await f.restart(true, "pi");
    assert.equal((await create()).runtime, "pi");
    assert.equal((await post(path, { decision: "allow-once" })).status, 410);
    assert.equal(await submit(current.sessionId, "native-file", requestId), run);
    assert.equal(records().at(-1).status, "interrupted");
    assert.equal(records().filter((e) => e.type === "run.finished").length, 1);
    assert.equal(records().filter((e) => e.type === "tool.started").length, 0);
    assert.equal(existsSync(join(f.workspace, "new.md")), false);
    assert.deepEqual(readFileSync(file), bytes);
    const follow = await replay(await submit(current.sessionId, "continue"));
    assert.match(follow, /"status":"completed"/);
    assert.equal(f.requests.at(-1)?.tools.length, 6);
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /357904/);
    const count = f.requests.length;
    writeFileSync(join(f.config.data, "dsh", current.sessionId, "session.json"), "{}");
    assert.match(await replay(await submit(current.sessionId, "next")), /"status":"failed"/);
    assert.equal(f.requests.length, count);
  },
);
