import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAction, desktopController } from "../production/plugins/computer-use.mjs";
import { restrict } from "../production/plugins/gateway.mjs";
import { createServer } from "node:http";
import { once } from "node:events";
import { adaptTools, providers } from "../production/plugins/provider.mjs";
import { toolNames } from "../production/configs/web.mjs";
import { seedComputerUse } from "../scripts/web.mjs";
import { source } from "../scripts/source.mjs";
import { projector } from "../production/plugins/trajectory/events.mjs";

test(
  "工作区首次默认关闭，不重置已有许可或改写其他设置",
  { skip: !existsSync(join(source, "packages/boot/app-boot/node_modules/yaml")) },
  (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "01ComputerUse-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, "profiles/web/cordis.patch.yml");
    const read = () => readFileSync(file, "utf8");
    seedComputerUse(root);
    assert.equal(JSON.parse(read())[0].config.enabled, false);
    for (const enabled of [true, false]) {
      const existing = "- id: ui-cua\n  config: { enabled: " + enabled + " }\n";
      writeFileSync(file, existing);
      seedComputerUse(root);
      assert.equal(read(), existing);
    }
    writeFileSync(
      file,
      "- id: permission\n  config: { defaultPreset: read-only }\n- id: ui-cua\n  config: { blockSystemInput: true }\n",
    );
    seedComputerUse(root);
    assert.match(read(), /blockSystemInput: true/);
    assert.match(read(), /read-only/);
    assert.match(read(), /enabled: false/);
    assert.equal(read().split("ui-cua").length, 2);
  },
);
test("插件页只允许本范围内的 CUA 配置、系统权限和应用授权操作", async () => {
  const gateway = { prepareInvocation: () => ({ method: () => ["unreviewed"] }) };
  restrict(gateway, (id) => id === "active");
  const invoke = (namespace, method, args = {}) => gateway.prepareInvocation({ namespace, method, args });
  const update = { ns: "ui-cua", expectedRevision: 2, ops: [{ op: "set", path: ["enabled"], value: true }] };
  await invoke("settings", "mutate", update);
  for (const change of [
    { ns: "other" },
    { expectedRevision: -1 },
    { ops: [] },
    { ops: [{ ...update.ops[0], path: ["enabled", "other"] }] },
    { ops: [{ ...update.ops[0], value: "true" }] },
    { ops: [{ ...update.ops[0], path: ["helperPath"] }] },
  ])
    await assert.rejects(invoke("settings", "mutate", { ...update, ...change }));
  for (const method of ["install", "remove", "setEnabled", "uninstall", "upgrade"])
    await assert.rejects(invoke("pluginManager", method));
  assert.deepEqual((await invoke("pluginManager", "listPlugins")).method(), []);
  const access = (method, args) => invoke("cuaAccess", method, args);
  await access("sessionApps", { sessionId: "active" });
  await access("revoke", { id: "a".repeat(64) });
  await access("requestPermission", { permission: "accessibility", locale: "zh-CN" });
  for (const [method, args] of [
    ["enablePersistentPtc", {}],
    ["revoke", { id: "other" }],
    ["sessionApps", { sessionId: "foreign" }],
    ["openSettings", { permission: "all", locale: "zh" }],
    ["systemStatus", { extra: true }],
  ])
    await assert.rejects(access(method, args));
});
const target = { appHandle: "app", windowId: "window" };
const read = { method: "getState", params: target };
const click = { method: "click", params: { ...target, snapshotId: "snapshot", elementId: "control" } };
const observe = async () => ({ value: { ...target, focusedWindowId: "window", snapshotId: "snapshot" } });
test("原生工具目录随插件和模型能力变化，关闭手动按下与释放操作", () => {
  const rules = ["click", "sendKeyEvent", "screenshot", "toggleMouse"].map((method) => ({
    properties: { method: { const: method } },
  }));
  const catalog = () =>
    [...toolNames, "cua"].map((name) => ({
      function: { name, description: "", parameters: { properties: {}, oneOf: rules } },
    }));
  assert.throws(() => adaptTools(catalog(), false, false));
  assert.throws(() => adaptTools([...catalog(), catalog()[0]], true, true));
  for (const vision of [true, false]) {
    const tools = catalog();
    adaptTools(tools, true, vision);
    assert.deepEqual(
      tools.at(-1).function.parameters.oneOf.map((r) => r.properties.method.const),
      vision ? ["click", "screenshot"] : ["click"],
    );
  }
  for (const method of ["click", "show", "activate", "getApp", "launchApp", "typeText", "pressKey"])
    assert.ok(checkAction({ method, params: target }, "read-only", true));
  assert.equal(checkAction(read, "read-only", false), undefined);
  assert.ok(checkAction({ method: "screenshot", params: target }, "workspace-write", false));
  for (const method of ["sendKeyEvent", "toggleMouse", "runCode", "unknown"])
    assert.ok(checkAction({ method, params: target }, "danger-full-access", true));
  assert.ok(
    checkAction({ method: "getState", params: { ...target, maxDepth: 25 } }, "workspace-write", false),
  );
});
function controller() {
  const events = {},
    agents = new Map(),
    facts = [];
  let off, mount;
  const ctx = {
    permissionPresets: { current: (s) => s.mode },
    agents,
    inject(_, cb) {
      mount = () =>
        cb({
          effect: (fn) => {
            off = fn();
          },
        });
      mount();
    },
    on(event, fn) {
      events[event] = fn;
    },
    emit(_, session, id, data) {
      facts.push(data);
    },
  };
  const desktop = desktopController(ctx, [["vision", "model"]]);
  const turn = (agent, stage) => events["session/event"](agent.session, { type: "turn/" + stage });
  function newAgent(id) {
    const session = {
      id,
      mode: "workspace-write",
      header: { agentPreset: "standard" },
      requestHeader: () => ({ config: { provider: "text", model: "model" } }),
    };
    const abort = new AbortController();
    const agent = { id, session, abort, cancel: () => abort.abort() };
    agents.set(id, agent);
    turn(agent, "start");
    return agent;
  }
  const action = (agent, args = read) =>
    desktop.prepare(
      { agent, arguments: args, definition: {}, toolStep: {}, callId: "test", signal: agent.abort.signal },
      agent.session.mode,
    );
  return { desktop, action, newAgent, turn, events, facts, disable: () => off(), enable: () => mount() };
}
test("桌面独占、根会话限制、同轮串行及旧窗口和焦点失效", async () => {
  const { newAgent, action, turn, facts } = controller();
  const a = newAgent("a"),
    b = newAgent("b");
  b.session.header.origin = "subagent";
  assert.ok(action(b).reason);
  delete b.session.header.origin;
  assert.ok(action(a, { method: "screenshot", params: target }).reason);
  const order = [];
  await Promise.all([
    action(a).run(async () => {
      order.push(1);
      await Promise.resolve();
      order.push(2);
      return observe();
    }),
    action(a, click).run(async () => {
      order.push(3);
      return { value: { dispatched: true } };
    }),
  ]);
  assert.deepEqual(order, [1, 2, 3]);
  assert.deepEqual(facts, [{ phase: "dispatch", sent: true }]);
  await assert.rejects(action(a, click).run(observe), /窗口/);
  await action(a).run(observe);
  assert.equal(facts.at(-1).phase, "readback");
  await assert.rejects(
    action(a, { ...click, params: { ...click.params, snapshotId: "old" } }).run(observe),
    /窗口/,
  );
  await action(a).run(async () => ({ value: { ...target, focusedWindowId: "other" } }));
  await assert.rejects(action(a, { method: "typeText", params: target }).run(observe), /窗口/);
  assert.match(action(b).reason, /另一会话/);
  turn(a, "end");
  assert.ok(action(b).run);
});
test("等待授权时停用、重新打开、迟到回答和中途切换权限均不恢复输入", async () => {
  const { newAgent, action, turn, events, disable, enable } = controller();
  const a = newAgent("a"),
    b = newAgent("b");
  const pending = Promise.withResolvers(),
    asked = Promise.withResolvers();
  const ticket = action(a, { method: "getApp", params: { selector: "demo" } }).run(async () => {
    asked.resolve();
    return events["user-questions/request"](
      {
        agent: a,
        questions: [{ id: "cua-app-access", intent: { kind: "approval", approve: "allow", reject: "deny" } }],
      },
      () => pending.promise,
    );
  });
  await asked.promise;
  disable();
  assert.ok(a.abort.signal.aborted);
  enable();
  pending.resolve({ answers: [{ id: "cua-app-access", selected: ["allow"] }] });
  await assert.rejects(ticket, /失效/);
  assert.ok(action(a).reason);
  turn(a, "end");
  turn(b, "start");
  const prepared = action(b);
  b.session.mode = "read-only";
  await assert.rejects(prepared.run(observe), /权限/);
});
test("轨迹投影只允许已知方法名，丢弃所有界面原文及输入", () => {
  const p = projector();
  for (const method of ["getState", "click", "PRIVATE_METHOD"]) {
    const fact = p.event({
      time: 1,
      seq: 1,
      type: "tool/call",
      data: {
        name: "cua",
        callId: "PRIVATE_ID",
        step: 1,
        arguments: JSON.stringify({ method, params: { text: "PRIVATE_TEXT" } }),
      },
    });
    assert.equal(fact.method, method === "PRIVATE_METHOD" ? "unknown" : method);
    assert.doesNotMatch(JSON.stringify(fact), /PRIVATE/);
  }
});

test("图像路径只在已启用的图像模型转发受限内联图片，不向文本接口重发", async (t) => {
  const hits = [];
  const remote = createServer(async (req, res) => {
    let buffer = "";
    for await (const part of req) buffer += part;
    const body = JSON.parse(buffer);
    hits.push(body.model);
    if (body.model === "reject") {
      res.writeHead(422).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" }).end("data: [DONE]\n\n");
  });
  remote.listen(0, "127.0.0.1");
  await once(remote, "listening");
  t.after(() => {
    remote.closeAllConnections();
    remote.close();
  });
  const catalog = ["vision", "text", "reject"].map((id) => ({
    model: id,
    id,
    name: id,
    imageInput: id !== "text",
    baseUrl: "http://127.0.0.1:" + remote.address().port,
  }));
  const route = await providers(catalog, "/test-private", new AbortController().signal);
  t.after(() => route.close());
  route.enable();
  route.setComputerUse(true);
  const send = async (id, url) => {
    const p = Object.values(route.providers).find((p) => p.displayName === id);
    const response = await fetch(p.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + route.env[p.apiKeyEnv] },
      body: JSON.stringify({
        model: id,
        stream: true,
        tools: toolNames.map((name) => ({ function: { name, parameters: { properties: {} } } })),
        messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }],
      }),
    });
    await response.text();
    return response.status;
  };
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  assert.equal(await send("vision", pixel), 200);
  assert.equal(await send("text", pixel), 400);
  assert.equal(await send("vision", "https://example.org/image"), 400);
  assert.equal(await send("vision", pixel + "A".repeat(6 * 1024 * 1024)), 400);
  assert.equal(await send("reject", pixel), 400);
  route.setComputerUse(false);
  assert.equal(await send("vision", pixel), 400);
  assert.deepEqual(hits, ["vision", "reject"]);
});

test("已提交的输入被中止后不重放，另一会话须等到原调用结束", async () => {
  const { newAgent, turn, action } = controller();
  const first = newAgent("first"),
    other = newAgent("other");
  await action(first).run(observe);
  const entered = Promise.withResolvers(),
    returned = Promise.withResolvers();
  let dispatches = 0;
  const send = () => {
    dispatches++;
    entered.resolve();
    return returned.promise;
  };
  const active = action(first, click).run(send);
  const next = action(first, click).run(send);
  await entered.promise;
  first.abort.abort();
  turn(first, "end");
  assert.match(action(other).reason, /另一会话/);
  returned.resolve({ value: { dispatched: true } });
  await assert.rejects(active, /中断/);
  await assert.rejects(next, /停止/);
  assert.equal(dispatches, 1);
  await action(other).run(observe);
});
test("系统输入审批与应用审批分开记录，拒绝后阻断本轮其余工具", async () => {
  const { newAgent, action, events, desktop, facts } = controller();
  const agent = newAgent("system");
  agent.session.mode = "danger-full-access";
  await action(agent).run(observe);
  const id = "cua-system-input";
  const invoke = action(agent, click).run(async () => {
    await events["user-questions/request"](
      { agent, questions: [{ id, intent: { kind: "approval", approve: "yes", reject: "no" } }] },
      async () => ({ answers: [{ id, selected: ["no"] }] }),
    );
    return { isError: true };
  });
  await assert.rejects(invoke, /拒绝/);
  assert.ok(desktop.refused(agent.session));
  assert.deepEqual(
    facts.map((f) => [f.phase, f.category]),
    [
      ["ask", "system-input"],
      ["decision", "system-input"],
    ],
  );
  assert.equal(facts.at(-1).outcome, "rejected");
});
