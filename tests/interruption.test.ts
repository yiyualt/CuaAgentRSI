import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fixture } from "./fixture.js";

test(
  "AC9 · killing the service during a live run preserves history without a second inference",
  { timeout: 18000 },
  async (t) => {
    const app = await fixture();
    t.after(app.close);
    async function launch() {
      const child = spawn(process.execPath, ["--import", "tsx", "server/main.ts"], {
        env: {
          ...process.env,
          WORKSPACE: app.workspace,
          CUA_AGENT_RSI_DATA: join(app.dir, "isolated"),
          CUA_AGENT_RSI_MODELS: app.file,
          PORT: "0",
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      t.after(() => {
        if (child.exitCode === null && !child.killed) child.kill();
      });
      const [line] = await once(child.stdout, "data");
      const address = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      assert.ok(address);
      return { child, api: address + "/api" };
    }
    const first = await launch();
    const post = async (path: string, body: object) =>
      (
        await fetch(first.api + path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json();
    const { sessionId } = await post("/sessions", {});
    const { runId } = await post("/sessions/" + sessionId + "/runs", {
      modelId: "alpha",
      text: "slow",
      requestId: randomUUID(),
    });
    const path = "/runs/" + runId + "/events";
    const res = await fetch(first.api + path);
    const reader = res.body!.getReader();
    let prefix = "";
    while (!prefix.includes("第一段")) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      prefix += new TextDecoder().decode(value);
    }
    const exited = once(first.child, "exit");
    first.child.kill("SIGKILL");
    await exited;
    const second = await launch();
    const replay = await (await fetch(second.api + path)).text();
    const records = (s: string) =>
      s
        .split("\n")
        .filter((row) => row.startsWith("data: "))
        .map((row) => JSON.parse(row.slice(6)));
    assert.deepEqual(records(replay).slice(0, records(prefix).length), records(prefix));
    assert.match(replay, /"status":"interrupted"/);
    assert.equal(app.requests.length, 1);
    const closed = once(second.child, "exit");
    second.child.kill("SIGTERM");
    await closed;
  },
);
