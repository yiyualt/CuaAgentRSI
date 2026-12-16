import { install, lifetime } from "../production/plugins/guard.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { snapshot } from "../production/plugins/workspace.mjs";
import { models } from "../production/configs/models.mjs";
import { providers } from "../production/plugins/provider.mjs";
import { restrict } from "../production/plugins/gateway.mjs";
import { profile } from "../production/configs/web.mjs";
import { summary } from "./trajectory/host.mjs";

function sample(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "01Workspace-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "project"),
    view = join(dir, "view"),
    vendor = join(root, "vendor");
  mkdirSync(vendor, { recursive: true });
  return { dir, root, view, vendor };
}
test("真实路径只排除受管 vendor，保留其他同名目录，拒绝链接、凭据、二进制与越界写入", (t) => {
  const { dir, root, view, vendor } = sample(t);
  writeFileSync(join(vendor, "hidden"), "hidden");
  const nested = join(root, "nested/vendor");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "ok"), "ok");
  const outside = join(dir, "secret");
  writeFileSync(outside, "private");
  symlinkSync(outside, join(root, "link"));
  linkSync(outside, join(root, "hard"));
  const blocked = [".env", "secret.pem", "models.local.json", "id_rsa"];
  for (const name of blocked) writeFileSync(join(root, name), "test");
  writeFileSync(join(root, "binary"), Buffer.from([0, 1]));
  writeFileSync(join(root, "large"), "a".repeat(32769));
  const prepare = snapshot(root, view, [vendor]);
  assert.deepEqual(readdirSync(view), ["nested"]);
  assert.equal(prepare("read", { file_path: "nested/vendor/ok" }).path, "nested/vendor/ok");
  for (const path of [
    ...blocked,
    "binary",
    "large",
    "link",
    "hard",
    "../secret",
    outside,
    "vendor/hidden",
    "vendor/new",
    "nested/../../secret",
  ]) {
    for (const name of ["read", "write"])
      assert.throws(() => prepare(name, { file_path: path, content: "unsafe" }));
  }
  assert.throws(() => prepare("bash", { command: "pwd && npm test" }));
  assert.throws(() => prepare("glob", { pattern: "../*" }));
  assert.throws(() => snapshot(vendor, view, [vendor]));
  assert.equal(readFileSync(outside, "utf8"), "private");
});
test("文件内容与预览不同、审批期间变更和旧决定均不能写回", (t) => {
  const { root, view } = sample(t);
  const path = join(root, "demo"),
    copy = join(view, "demo");
  writeFileSync(path, "original");
  const prepare = snapshot(root, view);
  const action = prepare("edit", { file_path: "demo", old_string: "original", new_string: "new" });
  assert.equal(action.preview.before, "original");
  assert.equal(action.preview.after, "new");
  assert.throws(action.commit);
  writeFileSync(copy, "new");
  action.commit();
  assert.throws(action.commit);
  const next = prepare("write", { file_path: "demo", content: "stale" });
  writeFileSync(copy, "stale");
  writeFileSync(path, "changed");
  assert.throws(next.verify);
  assert.throws(next.commit);
  assert.equal(readFileSync(path, "utf8"), "changed");
});
test("远程 HTTP 仍须匹配显式来源，网页只显示配置的模型名称", async (t) => {
  const { dir } = sample(t),
    file = join(dir, "models.json");
  const model = {
    id: "test",
    model: "model",
    name: "test",
    apiKeyEnv: "MY_KEY",
    baseUrl: "http://example.org:8080/v1",
    deepseekThinking: true,
  };
  writeFileSync(file, JSON.stringify([model]));
  const env = { MY_KEY: "not-for-browser", CUA_AGENT_RSI_HTTP_ORIGIN: "http://example.org:8080" };
  assert.throws(() => models(file, { ...env, CUA_AGENT_RSI_HTTP_ORIGIN: "http://example.org" }));
  assert.throws(() => models(file, { ...env, MY_KEY: "" }), /密钥/);
  const route = await providers(models(file, env), dir, new AbortController().signal);
  t.after(() => route.close());
  const [provider] = Object.values(route.providers);
  assert.equal(provider.displayName, model.name);
  assert.equal(provider.models[0].name, model.name);
  const patch = JSON.stringify(profile(dir, route.providers, false));
  assert.ok(!patch.includes(env.MY_KEY));
  assert.ok(!patch.includes(new URL(model.baseUrl).host));
  writeFileSync(file, JSON.stringify([model, model]));
  assert.throws(() => models(file, env));
  assert.deepEqual(models(undefined), []);
});
test("阻止原生客户端从终端、工作区、设置和附件绕过工具授权", async () => {
  const gateway = { prepareInvocation: () => true };
  restrict(gateway);
  for (const [namespace, method] of [
    ["workspace", "create"],
    ["terminal", "open"],
    ["workspaceFiles", "read"],
    ["settings", "update"],
    ["session", "attachment"],
    ["session", "create"],
    ["commands", "execute"],
    ["models", "setDefault"],
  ]) {
    await assert.rejects(gateway.prepareInvocation({ namespace, method, args: { request: { cwd: "/" } } }));
  }
  assert.equal(await gateway.prepareInvocation({ namespace: "session", method: "list" }), true);
});
test("测试摘要只从同轮事件提取允许的字段", () => {
  const events = [
    ["turn/start", { turn: 1 }],
    ["tool/call", { callId: "old", name: "old" }],
    ["turn/start", { turn: 2 }],
    ["tool/call", { callId: "x", name: "edit", arguments: "private" }],
    ["approval/asked", { id: "a", callId: "x" }],
    ["approval/decided", { id: "a", outcome: "rejected" }],
    ["tool/result", { message: { toolCallId: "x", isError: true, content: "private" } }],
    ["turn/end", { reason: { kind: "completed" } }],
  ];
  const result = summary(events.map(([type, data]) => ({ type, data })));
  assert.deepEqual(result.tools, [{ tool: "edit", approval: "rejected", result: "error" }]);
  assert.equal(result.model, "unknown");
  assert.equal(result.end, "completed");
});

test("审批只接受首个决定，五分钟到期，拒绝、停止或重启后均失效", async (t) => {
  const { root, dir } = sample(t);
  const hooks = {},
    ctx = {
      on: (id, handler) => {
        hooks[id] = handler;
      },
    };
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
  });
  const prepare = () => ({ preview: { command: "npm test" } });
  install(ctx, root, prepare);
  const agent = { session: { id: "agent", header: { cwd: process.cwd() } } };
  let runs = 0,
    now = 100;
  t.mock.method(Date, "now", () => now);
  const run = () => {
    runs++;
    return { isError: false };
  };
  async function request(callId) {
    const abort = new AbortController();
    const exec = { agent, name: "bash", callId, arguments: { command: "npm test" }, signal: abort.signal };
    const result = await hooks["tools/pre-execute"](exec, () => ({ kind: "allow" }));
    assert.equal(result.kind, "ask");
    const decide = (answer) =>
      hooks["approval/request"]({ agent, callId, signal: abort.signal }, () => answer);
    const dispatch = () => hooks["tools/execute"](exec, run);
    return { abort, decide, dispatch };
  }
  const one = await request("one");
  const races = await Promise.all([one.decide("allowed-once"), one.decide("allowed-once")]);
  assert.deepEqual(races, ["allowed-once", "rejected"]);
  await one.dispatch();
  await assert.rejects(one.dispatch());
  const stale = await request("expired");
  assert.equal(lifetime, 300000);
  now += lifetime;
  assert.equal(await stale.decide("allowed-once"), "cancelled");
  await assert.rejects(stale.dispatch());
  const denied = await request("reject");
  await denied.decide("rejected");
  await assert.rejects(denied.dispatch());
  const stopped = await request("stop");
  await stopped.decide("allowed-once");
  stopped.abort.abort();
  await assert.rejects(stopped.dispatch());
  const restart = await request("restart");
  install(ctx, root, prepare);
  assert.equal(await restart.decide("allowed-once"), "rejected");
  await assert.rejects(restart.dispatch());
  assert.equal(runs, 1);
});
