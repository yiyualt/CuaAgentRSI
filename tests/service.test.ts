import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { eventSchema, type RunEvent } from "../shared/protocol.js";
import { fixture, sample, sentinel } from "./fixture.js";
import { Conversations } from "../server/runs.js";
import { createRuntime, piExecutor } from "../agent/pi.js";

async function client(options?: Parameters<typeof fixture>[0]) {
  const f = await fixture(options);
  const request = (path: string, options?: RequestInit) => {
    // Tests restart a listener on the same port before Node's idle pool gets a FIN.
    const headers = new Headers(options?.headers);
    headers.set("Connection", "close");
    return fetch(f.url + "/api" + path, { signal: AbortSignal.timeout(12000), ...options, headers });
  };
  const post = (path: string, body: unknown = {}) =>
    request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const newRoom = async () => String((await (await post("/sessions")).json()).sessionId);
  const sid = await newRoom();
  const send = (text: string, modelId = "alpha", requestId = randomUUID(), room = sid) =>
    post("/sessions/" + room + "/runs", { text, modelId, requestId });
  async function submit(...input: Parameters<typeof send>) {
    const res = await send(...input);
    const body = await res.json();
    assert.equal(res.status, 202, JSON.stringify(body));
    return String(body.runId);
  }
  async function events(run: string, args = "", headers?: Record<string, string>): Promise<RunEvent[]> {
    const res = await request("/runs/" + run + "/events" + args, { headers });
    assert.equal(res.status, 200);
    const data = await res.text();
    assert.ok(!data.includes(sentinel));
    return data
      .split("\n")
      .filter((row) => row.startsWith("data: "))
      .map((row) => eventSchema.parse(JSON.parse(row.slice(6))));
  }
  return { ...f, request, newRoom, sid, send, submit, events, post };
}

test("AC1, AC2, AC7 · Pi sessions survive restarts and use only the selected model", async (t) => {
  const c = await client();
  t.after(c.close);
  assert.equal((await c.send("   ")).status, 400);
  assert.equal((await c.send("x", "missing")).status, 400);
  assert.equal(c.requests.length, 0);
  const first = await c.events(await c.submit("private marker 84215"));
  assert.equal(first.at(-1)?.type, "run.finished");
  assert.ok(JSON.stringify(first).includes("Alpha-model"));
  assert.deepEqual(c.requests[0].tools.map((t) => t.function.name).sort(), ["list_workspace", "read_text"]);
  const b = await c.newRoom();
  await c.events(await c.submit("other chat", "alpha", randomUUID(), b));
  assert.ok(!JSON.stringify(c.requests[1]).includes("84215"));
  await c.restart();
  const next = await c.events(await c.submit("continue", "beta"));
  assert.ok(JSON.stringify(next).includes("Beta-model"));
  assert.equal(c.requests.length, 3);
  assert.equal(c.requests[2].model, "Beta-model");
  assert.ok(JSON.stringify(c.requests[2]).includes("84215"));
  const room = await (await c.request("/sessions/" + c.sid)).json();
  assert.equal(room.modelId, "beta");
  assert.equal(room.activeRunId, null);
  assert.equal(room.runs.length, 2);
  await c.restart(false);
  assert.equal((await c.send("x")).status, 503);
  assert.deepEqual((await (await c.request("/models")).json()).models, []);
});

test("Pi sends the configured DeepSeek thinking mode through a custom gateway", async (t) => {
  for (const deepseekThinking of [true, false]) {
    const c = await client({ deepseekThinking });
    t.after(c.close);
    const events = await c.events(await c.submit("hello"));
    assert.equal(events.at(-1)?.type, "run.finished");
    assert.deepEqual(c.requests[0].thinking, { type: deepseekThinking ? "enabled" : "disabled" });
    assert.equal(c.requests[0].reasoning_effort, deepseekThinking ? "high" : undefined);
  }
});

test("AC3, AC4 · real Pi tool loop, ordered stream and scoped reads", async (t) => {
  const c = await client();
  t.after(c.close);
  const log = await c.events(await c.submit("tools"));
  const tools = log.filter((e) => e.type === "tool.finished");
  assert.deepEqual(
    tools.map((e) => e.ok),
    [true, false, false, false],
  );
  assert.equal(tools[0].summary, sample);
  assert.deepEqual(
    log.filter((e) => e.type === "text.final").map((e) => e.text),
    ["正在核对文件。", sample],
  );
  assert.ok(log.findIndex((e) => e.type === "text.delta") < log.findIndex((e) => e.type === "tool.started"));
  assert.doesNotMatch(JSON.stringify([log, c.requests]), /OUTSIDE_PRIVATE_CONTENT/);
  assert.equal(log.at(-1)?.type, "run.finished");
  assert.deepEqual(
    log.map((e) => e.seq),
    log.map((_, i) => i + 1),
  );
});

test("AC5 · duplicate POST, cancellation and recovery", async (t) => {
  const c = await client();
  t.after(c.close);
  const token = randomUUID();
  const run = await c.submit("slow", "alpha", token);
  const url = "/runs/" + run;
  assert.equal(await c.submit("slow", "alpha", token), run);
  assert.equal((await c.send("changed", "alpha", token)).status, 409);
  assert.equal((await c.send("busy")).status, 409);
  const reply = await c.request(url + "/events");
  const stream = reply.body!.getReader();
  let data = "";
  while (!data.includes("第一段")) {
    const { value, done } = await stream.read();
    assert.ok(!done);
    data += new TextDecoder().decode(value);
  }
  assert.doesNotMatch(data, /run.finished/);
  await c.post(url + "/abort");
  await stream.cancel();
  const log = await c.events(run);
  assert.equal(log.filter((e) => e.type === "run.finished").length, 1);
  assert.deepEqual(
    log.slice(-2).map((e) => e.type),
    ["run.stopping", "run.finished"],
  );
  assert.equal((await (await c.post(url + "/abort")).json()).status, "cancelled");
  assert.deepEqual(await c.events(run), log);
  await c.events(await c.submit("next"));
  assert.equal(c.requests.length, 2);
});

test("AC6, AC10 · upstream failures keep partial text and never return auth data", async (t) => {
  const c = await client();
  t.after(c.close);
  const broken = await c.events(await c.submit("broken"));
  assert.match(JSON.stringify(broken), /第一段/);
  assert.match(JSON.stringify(broken.at(-1)), /failed/);
  const denied = await c.events(await c.submit("deny-provider"));
  assert.match(JSON.stringify(denied.at(-1)), /failed/);
  assert.equal(c.requests.length, 2);
  const files = readdirSync(c.config.data, { recursive: true, encoding: "utf8" });
  for (const file of files.filter((f) => f.endsWith(".jsonl"))) {
    assert.ok(!readFileSync(join(c.config.data, file), "utf8").includes(sentinel), "leaked in " + file);
  }
  assert.ok(!(await (await c.request("/models")).text()).includes(sentinel));
});

test("AC5 · stop at tool start and ignore late completions", async (t) => {
  const { config, close, requests } = await fixture();
  t.after(close);
  const runtime = await createRuntime(config.data, config.models.values());
  const rooms = new Conversations(config, piExecutor(config.root, config.data, runtime));
  const room = rooms.create();
  const run = rooms.run(
    rooms.submit(room.sessionId, { text: "tools", modelId: "alpha", requestId: randomUUID() }),
  );
  run.listeners.add((event) => {
    if (event.type === "tool.started") run.abort();
  });
  await run.done;
  run.append({ type: "run.finished", status: "completed" });
  assert.equal(run.status, "cancelled");
  assert.equal(requests.length, 1);
  assert.equal(run.events.filter((e) => e.type === "run.finished").length, 1);
  assert.equal(rooms.session(room.sessionId).info().activeRunId, null);
});

test("AC8, AC9 · replay cursor, interrupted recovery, no re-execution", async (t) => {
  const c = await client();
  t.after(c.close);
  const run = await c.submit("test");
  const all = await c.events(run);
  assert.deepEqual(await c.events(run, "?after=1", { "Last-Event-ID": "2" }), all.slice(2));
  assert.deepEqual(await c.events(run, "?after=1"), all.slice(1));
  for (const bad of ["-1", "1x", "9999"]) {
    assert.equal((await c.request("/runs/" + run + "/events?after=" + bad)).status, 400);
  }
  const path = join(c.config.data, "runs", run + ".jsonl");
  const content = readFileSync(path, "utf8").trim().split("\n");
  writeFileSync(path, content.slice(0, -1).join("\n") + "\n");
  appendFileSync(path, '{"type":"run.fin');
  await c.restart();
  const restored = await c.events(run);
  assert.deepEqual(restored.slice(0, -1), all.slice(0, -1));
  assert.match(JSON.stringify(restored.at(-1)), /interrupted/);
  await c.restart();
  assert.deepEqual(await c.events(run), restored);
  assert.equal(c.requests.length, 1);
});

test("AC10 · reject cross-site, unknown and malformed input", async (t) => {
  const c = await client();
  t.after(c.close);
  for (const headers of [{ origin: "https://outside.invalid" }, { "sec-fetch-site": "cross-site" }]) {
    assert.equal(
      (await c.request("/sessions", { headers: new Headers(Object.entries(headers)) })).status,
      403,
    );
  }
  assert.equal((await c.request("/sessions", { method: "POST" })).status, 403);
  assert.equal((await c.request("/sessions/" + randomUUID())).status, 404);
  assert.equal((await c.request("/sessions/invalid")).status, 400);
  const payload = {
    requestId: randomUUID(),
    text: "test",
    modelId: "alpha",
    cwd: "/",
    baseUrl: "http://localhost/",
  };
  assert.equal((await c.post("/sessions/" + c.sid + "/runs", payload)).status, 400);
  assert.equal(c.requests.length, 0);
});

test("AC7, AC9 · a damaged session is never replaced with an empty transcript", async (t) => {
  const c = await client();
  t.after(c.close);
  await c.events(await c.submit("saved"));
  const dir = join(c.config.data, "sessions", c.sid);
  const file = join(dir, readdirSync(dir).find((name) => name.endsWith(".jsonl"))!);
  appendFileSync(file, "{bad");
  const damaged = readFileSync(file, "utf8");
  await c.restart();
  const log = await c.events(await c.submit("keep history"));
  assert.match(JSON.stringify(log.at(-1)), /failed/);
  assert.equal(readFileSync(file, "utf8"), damaged);
  assert.equal(c.requests.length, 1);
  writeFileSync(join(c.config.data, "runs", "bad.jsonl"), "broken\n");
  await c.restart();
  assert.match((await (await c.request("/models")).json()).notice, /损坏/);
  assert.equal((await (await c.request("/sessions")).json()).length, 1);
});
