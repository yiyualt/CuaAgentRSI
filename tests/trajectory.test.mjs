import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  mkdirSync,
  statSync,
  chmodSync,
  readdirSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { analyze } from "../rsi/trajectory/analysis.mjs";
import { attemptUsage, usageOf } from "../rsi/trajectory/schema.mjs";
import { openStore } from "../rsi/trajectory/store.mjs";
import { writer } from "../rsi/trajectory/queue.mjs";
import { projector, recoverFacts } from "../production/plugins/trajectory/events.mjs";
import { respond, restore } from "../production/plugins/trajectory/host.mjs";
import { modelVersions, productVersion } from "../production/plugins/trajectory/version.mjs";

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "01TraceData-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}
const pin = { repository: "https://example.org/sample.git", commit: "a".repeat(40) };
const version = { versionId: "demo" };
const secret = "NOT_FOR_TRAJECTORY";
const user = { sessionId: "test", turn: 1 };
const header = { id: user.sessionId, cwd: process.cwd(), agentPreset: "standard" };
const route = { model: "sample", provider: "cua-61" };
const configs = modelVersions([
  {
    id: "a",
    model: "sample",
    input: ["text", "image"],
    maxTokens: 2048,
    contextWindow: 8192,
    baseUrl: secret,
    key: secret,
    apiKeyEnv: secret,
  },
]);
function native() {
  const events = [];
  return {
    events,
    add(type, time, data = {}) {
      const event = { seq: events.length, type, time, data: { turn: 1, ...data } };
      events.push(event);
      return event;
    },
  };
}
const sample = () => {
  const { events, add } = native();
  function model(step, time, totalTokens) {
    const usage = { inputTokens: totalTokens - 30, outputTokens: 30, totalTokens };
    add("assistant/message", time, {
      step,
      message: { source: route, content: secret },
      usage,
      stream: [
        { type: "reasoning-chunks", texts: [secret] },
        { type: "chunk", chunk: { type: "usage", usage } },
      ],
    });
  }
  function call(step, name, time) {
    add("tool/call", time, { step, callId: "call" + step, name, arguments: secret });
  }
  function result(step, time) {
    add("tool/result", time, { step, message: { toolCallId: "call" + step, content: secret }, meta: secret });
  }
  add("turn/start", 0);
  add("step/start", 0, { step: 1 });
  add("system/message", 1, { message: { content: secret } });
  add("request/header", 2, { header: { config: route, tools: [{ name: "read", description: secret }] } });
  add("user/message", 3, { content: secret });
  model(1, 1100, 220);
  call(1, "read", 1150);
  result(1, 1199);
  add("step/end", 1200, { step: 1 });
  add("step/start", 1200, { step: 2 });
  model(2, 1600, 160);
  call(2, "edit", 1700);
  add("approval/asked", 1800, { id: "question", callId: "call2", reason: secret });
  add("approval/decided", 6800, { id: "question", outcome: "allowed-once" });
  result(2, 7100);
  add("step/end", 7200, { step: 2 });
  add("step/start", 7200, { step: 3 });
  model(3, 7900, 300);
  add("step/end", 8000, { step: 3 });
  add("turn/end", 8000, { reason: { kind: "completed" } });
  const project = projector(configs);
  return { events, facts: events.map(project.event).filter(Boolean) };
};
const items = (facts, owner = user) =>
  facts.map((fact) => ({ ...owner, fact, ...(fact.kind === "start" ? { version } : {}) }));
const trace = (facts) => analyze({ ...user, traceId: "sample", version, facts });

test("三步校准、重复事件、用量覆盖与独立最高值", () => {
  const { facts } = sample();
  const out = trace([...facts, ...facts]);
  assert.equal(out.summary.durationMs, 8000);
  assert.equal(out.summary.usage.total, 680);
  assert.equal(out.summary.usage.output, 90);
  assert.equal(out.summary.modelCalls, 3);
  assert.equal(out.summary.toolCalls, 2);
  assert.equal(out.steps[1].durationMs, 6000);
  assert.equal(out.steps[1].waitMs, 5000);
  assert.equal(out.steps[1].tools[0].durationMs, 5400);
  assert.deepEqual(out.longest.steps, [2]);
  assert.deepEqual(out.mostTokens.steps, [3]);
  assert.ok(!JSON.stringify([facts, out]).includes(secret));
  const last = facts.findLast((f) => f.kind === "model");
  last.usage = { reason: "missing" };
  const partial = trace(facts);
  assert.equal(partial.summary.usage.total, 380);
  assert.equal(partial.summary.usage.known, 2);
  assert.equal(partial.summary.usage.complete, false);
  assert.deepEqual(partial.mostTokens, { steps: [1], value: 220, eligible: 2 });
  last.usage = { total: 220 };
  assert.deepEqual(trace(facts).mostTokens.steps, [1, 3]);
  for (const f of facts) if (f.usage) f.usage = usageOf();
  assert.equal(trace(facts).summary.usage.total, null);
  assert.deepEqual(trace(facts).mostTokens.steps, []);
});
test("分项互斥、缺失、默认全零、冲突与越界", () => {
  const u = {
    inputTokens: 80,
    outputTokens: 30,
    cacheReadTokens: 20,
    cacheWriteTokens: 0,
    reasoningTokens: 10,
  };
  assert.equal(usageOf(u).total, 130);
  assert.equal(usageOf(u).input, 100);
  assert.equal(attemptUsage(undefined, u).total, 130);
  assert.equal(usageOf({ ...u, cacheWriteTokens: undefined }).reason, "incomplete");
  for (const bad of [
    { inputTokens: -1 },
    { inputTokens: 1.5 },
    { reasoningTokens: 31 },
    { outputTokens: Infinity },
    { totalTokens: 135 },
  ])
    assert.equal(usageOf({ ...u, ...bad }).reason, "invalid");
  assert.equal(usageOf({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }).reason, "unverified-zero");
  assert.equal(attemptUsage(u, { ...u, outputTokens: 29 }).reason, "conflict");
  assert.equal(attemptUsage(undefined, undefined).reason, "missing");
});
test("同一步重试，两个并行审批倒序返回，保留批准后的执行失败", () => {
  const { add, events } = native();
  const id = secret;
  add("turn/start", 0);
  add("step/start", 1, { step: 1 });
  add("assistant/attempt", 2, {
    step: 1,
    stream: [
      {
        type: "chunk",
        chunk: { type: "usage", usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 } },
      },
    ],
  });
  add("assistant/message", 4, {
    step: 1,
    message: { source: route },
    usage: { inputTokens: 80, outputTokens: 10, totalTokens: 90 },
  });
  for (const callId of [id, "other"]) {
    add("tool/call", 6, { callId, step: 1, name: "edit" });
    add("approval/asked", 7, { callId, id: callId });
  }
  add("approval/decided", 10, { id: "other", outcome: "rejected" });
  add("tool/result", 11, { step: 1, message: { toolCallId: "other", isError: true } });
  add("approval/decided", 12, { id, outcome: "allowed-once" });
  add("tool/result", 13, { step: 1, message: { toolCallId: id, isError: true }, error: { code: secret } });
  add("step/end", 15, { step: 1 });
  add("turn/end", 17, { reason: { kind: "completed" } });
  const result = trace(events.map(projector(configs).event).filter(Boolean));
  const [s] = result.steps;
  assert.deepEqual(
    s.attempts.map((a) => a.status),
    ["failed", "returned"],
  );
  assert.equal(s.usage.total, 100);
  assert.deepEqual(
    s.tools.map((t) => t.outcome),
    ["failed", "rejected"],
  );
  assert.equal(s.waitMs, 5);
  assert.equal(s.durationMs, 14);
  assert.ok(!JSON.stringify(result).includes(secret));
});
test("无步骤、时间倒退、未结算模型与无关联授权", () => {
  const { facts } = sample();
  assert.equal(trace([facts[0], facts.at(-1)]).steps.length, 0);
  facts.find((f) => f.kind === "step").time = 7000;
  assert.equal(trace(facts).steps[0].durationMs, null);
  const out = trace([
    ...facts.slice(0, 2),
    { key: "a", seq: 3, kind: "timing", time: 30, step: 1, config: {} },
    { key: "b", seq: 4, kind: "ask", time: 31, id: "b" },
    facts.at(-1),
  ]);
  assert.equal(out.steps[0].attempts[0].status, "unsettled");
  assert.equal(out.unlinkedApprovals.length, 1);
  assert.ok(out.summary.incomplete);
});
test("历史产品快照保持不变，模型同名参数变化可区分", (t) => {
  const root = fixture(t);
  const a = productVersion(root, pin, "a"),
    b = productVersion(root, pin, "b");
  assert.equal(a.product.commit, null);
  assert.notEqual(a.versionId, b.versionId);
  assert.equal(a.skills, "disabled");
  const config = projector(configs, { config: route }).config();
  assert.equal(config.weights, null);
  assert.deepEqual(config.input, ["text", "image"]);
  assert.notEqual(
    config.configId,
    projector([{ ...configs[0], input: ["text"] }], { config: route }).config().configId,
  );
  assert.notEqual(
    config.configId,
    projector([{ ...configs[0], maxTokens: 512 }], { config: route }).config().configId,
  );
  assert.ok(!JSON.stringify(configs).includes(secret));
});
test("脱离网页只读查询、按工作区隔离、幂等、稳定分页和拒绝异常路径", (t) => {
  const home = fixture(t);
  const { facts } = sample();
  const db = openStore(home);
  const batch = items(facts);
  db.write([...batch, ...batch]);
  const first = db.listTraces().items[0];
  db.write(batch.map((b) => ({ ...b, version: { versionId: "changed" } })));
  db.write(items(facts, { sessionId: "other", turn: 1 }));
  const page = db.listTraces({ limit: 1 });
  assert.notEqual(page.items[0].traceId, db.listTraces({ limit: 1, cursor: page.next }).items[0].traceId);
  assert.equal(db.listTraces({ allowed: ["test"] }).items.length, 1);
  assert.equal(db.listTraces({ allowed: [] }).items.length, 0);
  assert.equal(db.readTrace(first.traceId, ["other"]), null);
  db.close();
  const dir = join(home, "rsi");
  for (const f of readdirSync(dir)) {
    assert.equal(statSync(join(dir, f)).mode & 0o077, 0);
    assert(!readFileSync(join(dir, f)).includes(secret));
  }
  const reader = openStore(home, { readOnly: true });
  assert.deepEqual(reader.readTrace(first.traceId).summary, first);
  assert.equal(reader.readTrace(first.traceId).version.productVersionId, "demo");
  assert.throws(() => reader.write(batch));
  reader.close();
  const other = fixture(t);
  const different = openStore(other);
  assert.equal(different.readTrace(first.traceId), null);
  different.close();
  const unsafe = fixture(t);
  symlinkSync(dir, join(unsafe, "rsi"));
  assert.throws(() => openStore(unsafe));
  symlinkSync(join(dir, "trajectory.sqlite"), join(dir, "trajectory.sqlite-journal"));
  assert.throws(() => openStore(home));
});
test("保护未知数据库格式、损坏文件、访问权限与写入队列容量", async (t) => {
  const home = fixture(t),
    dir = join(home, "rsi");
  mkdirSync(dir, { mode: 0o700 });
  const file = join(dir, "trajectory.sqlite");
  writeFileSync(file, "broken", { mode: 0o600 });
  assert.throws(() => openStore(home));
  assert.equal(readFileSync(file, "utf8"), "broken");
  rmSync(file);
  const existing = new DatabaseSync(file);
  existing.exec("PRAGMA user_version = 77");
  existing.close();
  chmodSync(file, 0o600);
  const bytes = readFileSync(file);
  assert.throws(() => openStore(home), /Unsupported/);
  assert.deepEqual(readFileSync(file), bytes);
  chmodSync(file, 0o644);
  assert.throws(() => openStore(home), /Invalid/);
  const queue = writer(fixture(t), 1);
  queue.enqueue(items(sample().facts)[0]);
  queue.enqueue(items(sample().facts)[1]);
  await assert.rejects(queue.query("listTraces"));
  await queue.close();
});
test("恢复只访问已登记轮次，跳过继承记录，合成结束不产生精确耗时", async (t) => {
  const queue = writer(fixture(t));
  t.after(() => queue.close());
  const { events, facts } = sample();
  const stop = facts.findIndex((f) => f.kind === "result" && f.step === 2);
  await queue.query("write", items(facts.slice(0, stop)));
  const end = events.findIndex((e) => e.type === "tool/result" && e.data.step === 2);
  const snapshot = {
    session: header,
    inheritedEventCount: 1,
    events: [
      { type: "turn/start", data: { turn: 1 } },
      ...events.slice(0, end),
      {
        seq: end,
        time: 6800,
        type: "tool/result",
        data: {
          step: 2,
          message: { toolCallId: "call2", isError: true },
          error: { code: "TOOL_OUTCOME_UNKNOWN" },
        },
      },
      { seq: end + 1, time: 6800, type: "step/end", data: { step: 2 } },
      { seq: end + 2, time: 6800, type: "turn/end", data: { turn: 1, reason: { kind: "interrupted" } } },
    ],
  };
  assert.equal(recoverFacts(snapshot, 2).length, 0);
  let calls = 0;
  const sessions = {
    async readSession(id) {
      assert.equal(id, "test");
      calls++;
      return snapshot;
    },
  };
  await restore(queue, sessions);
  await restore(queue, sessions);
  assert.equal(calls, 1);
  const list = await queue.query("listTraces");
  const result = await queue.query("readTrace", list.items[0].traceId);
  assert.equal(result.summary.status, "interrupted");
  assert.equal(result.summary.durationMs, null);
  assert.equal(result.steps[1].durationMs, null);
  assert.equal(result.steps[1].tools[0].outcome, "unknown");
  assert.equal(result.steps[1].tools[0].durationMs, null);
  assert.equal(result.summary.usage.total, 380);
});
test("已结束的缺口仅对照原轮次，后续关闭采集的轮次不会被补入", async (t) => {
  const queue = writer(fixture(t));
  t.after(() => queue.close());
  const { events, facts } = sample();
  const missing = facts.findIndex((f) => f.kind === "model");
  facts[missing] = { key: "gap-5", kind: "gap", seq: facts[missing].seq };
  await queue.query("write", items(facts));
  const first = (await queue.query("listTraces")).items[0];
  assert.equal(first.incomplete, true);
  const snapshot = { session: header, events: [...events, { type: "turn/start", data: { turn: 2 } }] };
  await restore(queue, { readSession: async () => snapshot });
  const after = await queue.query("listTraces");
  assert.equal(after.items.length, 1);
  assert.equal(after.items[0].traceId, first.traceId);
  assert.equal(after.items[0].usage.total, 680);
  assert.equal(after.items[0].incomplete, false);
  assert.deepEqual(await queue.query("unfinished"), []);
});
test("异常筛选在分页前合并终态，保留原因与原有单状态查询", async (t) => {
  const store = writer(fixture(t));
  t.after(() => store.close());
  const reasons = ["error", "blocked", "max-tokens", "unknown", "interrupted"];
  for (const [i, reason] of [...reasons, "completed", "aborted"].entries()) {
    const { facts } = sample();
    facts.at(-1).reason = reason;
    await store.query("write", items(facts, { ...user, turn: i + 1 }));
  }
  const sessions = { listSessions: async () => [{ header }] };
  const found = [];
  let cursor = "";
  do {
    const req = new Request(
      "http://localhost/api/cua/traces?sessionId=test&status=abnormal&limit=2" + cursor,
    );
    const page = await (await respond(req, false, sessions, store)).json();
    assert.ok(page.items.length <= 2);
    found.push(...page.items.map((s) => s.status));
    cursor = page.next ? "&cursor=" + page.next.join(",") : "";
  } while (cursor);
  assert.deepEqual(found.sort(), reasons.sort());
  assert.equal((await store.query("listTraces", { status: "blocked" })).items.length, 1);
});
test("只读接口限制查询范围、游标与工作区权限", async (t) => {
  const store = writer(fixture(t));
  t.after(() => store.close());
  await store.query("write", items(sample().facts));
  const list = { listSessions: async () => [{ header }] };
  const request = (params, options) => new Request("http://localhost/api/cua/traces?" + params, options);
  const page = await respond(request("limit=5"), false, list, store);
  assert.match(page.headers.get("cache-control"), /no-store/);
  const {
    items: [{ traceId }],
  } = await page.json();
  for (const q of [
    "limit=0",
    "limit=-1",
    "limit=500",
    "limit=2&limit=2",
    "status=other",
    "path=x",
    "cursor=1,xx",
  ]) {
    assert.equal((await respond(request(q), false, list, store)).status, 400);
  }
  assert.equal((await respond(request("", { method: "POST" }), false, list, store)).status, 405);
  assert.equal((await respond(request("traceId=" + traceId), true, list, store)).status, 200);
  const wrong = { listSessions: async () => [{ header: { ...header, cwd: "/other" } }] };
  assert.equal((await respond(request("traceId=" + traceId), true, wrong, store)).status, 404);
  assert.equal((await respond(request("sessionId=test"), false, wrong, store)).status, 404);
  assert.deepEqual((await (await respond(request(""), false, wrong, store)).json()).items, []);
});
