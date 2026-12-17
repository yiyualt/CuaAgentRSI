import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  realpathSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAction, desktopController } from "../production/plugins/computer-use.mjs";
import { restrict } from "../production/plugins/gateway.mjs";
import { createServer } from "node:http";
import { once } from "node:events";
import { adaptTools, providers } from "../production/plugins/provider.mjs";
import { profile, toolNames } from "../production/configs/web.mjs";
import { releaseHelper } from "../scripts/computer-use.mjs";
import { seedComputerUse } from "../scripts/web.mjs";
import { root, source } from "../scripts/source.mjs";
import { projector } from "../production/plugins/trajectory/events.mjs";

test("缺少正式辅助程序时停用 macOS 提供方，避免触发源码版构建", () => {
  const config = profile("/home", {}, false);
  const id = process.platform === "darwin" ? "cua-macos" : "cua-runtime";
  assert.equal(config.find((row) => row.id === id).disabled, true);
  assert.throws(() => releaseHelper("/missing", "/missing", "../arm64"), /处理器/);
});

test(
  "官方辅助程序通过架构与签名检查，DSH 使用完整路径且保留原生输入审批",
  { skip: process.platform !== "darwin" || !existsSync(join(source, "packages/computer-use/cua-macos")) },
  () => {
    const path = releaseHelper();
    assert.ok(
      path.startsWith(
        join(root, "node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-" + process.arch) + "/",
      ),
    );
    assert.match(path, /\/[a-f0-9]{64}\/DSH Computer Use\.app\/Contents\/MacOS\/dsh-cua-native$/);
    const row = profile("/home", {}, false, [], path).find((entry) => entry.id === "cua-macos");
    assert.ok(!row.disabled);
    assert.equal(row.config.helperPath, path);
    assert.equal(row.config.requireSystemInputApproval, true);
  },
);

test("拒绝不同版本或与架构清单不一致的发布包", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "01CuaManifest-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = "@deepseek-ai/dsh-cua-macos";
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).optionalDependencies[name];
  const manifest = {
    version,
    teamId: "NAN929V4UM",
    applications: [{ architecture: "arm64", bundle: "a".repeat(64) }],
  };
  const save = (file, data) => writeFileSync(join(dir, file), JSON.stringify(data));
  save("package.json", { name, version });
  save("cua-helper.json", { ...manifest, version: "0.0.0" });
  assert.throws(() => releaseHelper(dir, dir, "arm64"), /不匹配/);
  save("cua-helper.json", manifest);
  mkdirSync(join(dir, "native/bin/darwin-arm64"), { recursive: true });
  for (const bundle of ["../dev", "b".repeat(64)]) {
    save("native/bin/darwin-arm64/current.json", { bundle });
    assert.throws(() => releaseHelper(dir, dir, "arm64"), /清单无效/);
  }
});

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
  assert.throws(() => adaptTools(catalog(), false, ["text"]));
  assert.throws(() => adaptTools([...catalog(), catalog()[0]], true, ["text", "image"]));
  for (const input of [["text", "image"], ["text"]]) {
    const vision = input.includes("image");
    const tools = catalog();
    const capabilities = {
      methods: ["click", "screenshot", "toggleMouse", "sendKeyEvent"],
      permissions: { accessibility: true, screenRecording: true },
      coordinateSpace: "screenshot-pixels",
    };
    const content = JSON.stringify(capabilities);
    const messages = [
      { role: "user", content },
      {
        role: "assistant",
        tool_calls: [
          { id: "caps", function: { name: "cua", arguments: '{"method":"getCapabilities","params":{}}' } },
          { id: "read", function: { name: "cua", arguments: '{"method":"getState","params":{}}' } },
        ],
      },
      { role: "tool", tool_call_id: "read", content },
      { role: "tool", tool_call_id: "caps", content },
    ];
    adaptTools(tools, true, input, messages);
    const projected = JSON.parse(messages.at(-1).content);
    assert.equal(messages[0].content, content);
    assert.equal(messages[2].content, content);
    assert.deepEqual(projected.permissions, capabilities.permissions);
    assert.equal(projected.coordinateSpace, vision ? capabilities.coordinateSpace : undefined);
    assert.deepEqual(projected.methods, vision ? ["click", "screenshot"] : ["click"]);
    assert.deepEqual(
      tools.at(-1).function.parameters.oneOf.map((r) => r.properties.method.const),
      projected.methods,
    );
  }
  for (const method of ["click", "show", "activate", "getApp", "launchApp", "typeText", "pressKey"])
    assert.ok(checkAction({ method, params: target }, "read-only", true));
  assert.equal(checkAction(read, "read-only", false), undefined);
  assert.ok(checkAction({ method: "screenshot", params: target }, "workspace-write", false));
  assert.equal(checkAction({ method: "screenshot", params: target }, "workspace-write", true), undefined);
  const pointer = { method: "click", params: { ...target, x: 50, y: 30 } };
  assert.match(checkAction(pointer, "workspace-write", false), /相对坐标/);
  assert.equal(checkAction(pointer, "workspace-write", true), undefined);
  pointer.params.relative = true;
  assert.equal(checkAction(pointer, "workspace-write", false), undefined);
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
    llm: {
      async resolveModelInfo(provider, model) {
        assert.equal(model, "model");
        return { inputModalities: provider === "vision" ? ["text", "image"] : ["text"] };
      },
    },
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
  const desktop = desktopController(ctx);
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
test("同一会话切换模型时只调整原生 CUA 的观察方式，保留其他说明和视觉模型的截图指引", async () => {
  const { events, newAgent } = controller();
  const { session } = newAgent("switch");
  const text = "Consent required.\n## Screenshots\ngetScreenshot()\n## Simulated mouse\nKeep approval.";
  session.requestHeader = () => undefined;
  for (const provider of ["vision", "text", "vision"]) {
    const modelSelection = { provider, model: "model" };
    const assembly = {
      sections: [
        { name: "computer-use:dsh-cua", text },
        { name: "other", text },
      ],
    };
    await events["system-prompt/assemble"](assembly, { session, modelSelection }, async () => assembly);
    session.requestHeader = () => ({ config: modelSelection });
    const result = assembly.sections[0].text;
    assert.equal(assembly.sections[1].text, text);
    assert.match(result, /Consent required/);
    assert.match(result, /Keep approval/);
    if (provider === "vision") assert.equal(result, text);
    else {
      assert.match(result, /getState/);
      assert.doesNotMatch(result, /getScreenshot/);
    }
  }
});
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
test("原生操作失败保留错误，先重新观察再继续，不能重放旧输入", async () => {
  for (const throws of [false, true]) {
    const { newAgent, action, desktop, facts } = controller();
    const agent = newAgent("menu");
    const menu = { method: "performAction", params: { ...click.params, action: "AXShowMenu" } };
    const error = Object.assign(new Error("Accessibility perform AXShowMenu failed with error -25204"), {
      code: "NATIVE_ERROR",
    });
    const failure = { isError: true, error: { message: error.message, info: { code: error.code } } };
    let attempts = 0;
    await action(agent).run(observe);
    const run = action(agent, menu).run(async () => {
      attempts++;
      if (throws) throw error;
      return failure;
    });
    if (throws) await assert.rejects(run, (e) => e === error);
    else assert.equal(await run, failure);
    assert.equal(desktop.refused(agent.session), false);
    await action(agent, { method: "getCapabilities", params: {} }).run(async () => ({ value: {} }));
    await assert.rejects(
      action(agent, menu).run(() => attempts++),
      /getState/,
    );
    assert.equal(attempts, 1);
    assert.deepEqual(facts, []);
    await action(agent).run(observe);
    await action(agent, click).run(async () => ({ value: { dispatched: true } }));
    await action(agent).run(observe);
    assert.deepEqual(
      facts.map((f) => f.phase),
      ["dispatch", "readback"],
    );
  }
});
test("应用查找失败可重新选择，原生保存的拒绝和撤销仍生效", async () => {
  const { newAgent, action, desktop, turn } = controller();
  const select = { method: "getApp", params: { selector: "Browser" } };
  for (const code of ["APP_ACCESS_DENIED", "APP_ACCESS_REVOKED"]) {
    const agent = newAgent(code);
    const failure = (code) => ({ isError: true, error: { info: { name: "NativeError", code } } });
    await action(agent, select).run(async () => failure("APP_NOT_FOUND"));
    assert.equal(desktop.refused(agent.session), false);
    const denied = failure(code);
    assert.equal(await action(agent, select).run(async () => denied), denied);
    assert.equal(desktop.refused(agent.session), true);
    assert.ok(action(agent).reason);
    turn(agent, "end");
  }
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
    input: id === "text" ? ["text"] : ["text", "image"],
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
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4z8AAAAMBAQCc479ZAAAAAElFTkSuQmCC";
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
  const denied = { isError: true, error: { info: { code: "SYSTEM_INPUT_DENIED" } } };
  const invoke = action(agent, click).run(async () => {
    await events["user-questions/request"](
      { agent, questions: [{ id, intent: { kind: "approval", approve: "yes", reject: "no" } }] },
      async () => ({ answers: [{ id, selected: ["no"] }] }),
    );
    return denied;
  });
  assert.equal(await invoke, denied);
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
