import { install, lifetime } from "../production/plugins/guard.mjs";
import { test } from "node:test";
import https from "node:https";
import { Readable } from "node:stream";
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
import { desktopPath, readDesktop, snapshot } from "../production/plugins/workspace.mjs";
import { fetchPage, permitted, webUrl } from "../production/plugins/web-fetch.mjs";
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
test("按次读取桌面仅返回一级名称或一个文本，限制敏感路径、链接和大小", (t) => {
  const { dir, root } = sample(t);
  const data = join(root, "01Data");
  const docs = join(root, "02资料");
  mkdirSync(data);
  mkdirSync(docs);
  writeFileSync(join(data, "session.txt"), "private");
  writeFileSync(join(docs, "说明.txt"), "样本");
  for (const name of [".env", "config.local.json", "id_rsa", "login.url", "token.txt"])
    writeFileSync(join(root, name), "secret");
  const read = (path, operation = "read") => readDesktop(root, { operation, path }, [data]);
  assert.equal(read(".", "list"), "02资料/");
  assert.equal(read("02资料", "list"), "说明.txt");
  assert.equal(read("02资料/说明.txt"), "样本");
  assert.throws(() => desktopPath({ operation: "write", path: "note" }));
  const outside = join(dir, "outside");
  writeFileSync(outside, "private");
  symlinkSync(dir, join(root, "redirect"));
  linkSync(outside, join(root, "link"));
  writeFileSync(join(root, "binary"), Buffer.from([0]));
  writeFileSync(join(root, "large"), "a".repeat(32769));
  for (const path of [
    "../outside",
    outside,
    ".env",
    "config.local.json",
    "01data/session.txt",
    "01Data/session.txt",
    "redirect/outside",
    "link",
    "large",
    "binary",
    "redirect\nfile",
    "vendor/README.md",
  ])
    assert.throws(() => read(path));
  assert.throws(() => read("redirect", "list"));
  assert.equal(readFileSync(outside, "utf8"), "private");
});
test("网页限制协议、目标域名、凭据和实际连接地址", () => {
  for (const url of [
    "http://example.com",
    "https://localhost",
    "https://api.local",
    "https://127.0.0.1/",
    "https://[::1]",
    "https://2130706433",
    "https://u:p@example.com",
    "https://example.com:8443",
    "file:///etc/hosts",
    "https://example.com/\n",
    "https://example.com/" + "a".repeat(2048),
  ])
    assert.throws(() => webUrl(url));
  assert.equal(webUrl("https://example.com/测试").pathname, "/%E6%B5%8B%E8%AF%95");
  for (const ip of [
    "127.0.0.1",
    "10.0.1.1",
    "169.254.169.254",
    "192.168.1.1",
    "172.20.1.2",
    "100.64.0.1",
    "::ffff:127.0.0.1",
    "224.0.0.1",
    "0.0.0.0",
  ])
    assert.equal(permitted(ip, true), false);
  assert.equal(permitted("198.18.1.1"), false);
  assert.equal(permitted("198.18.1.1", true), true);
  assert.equal(permitted("93.184.216.34"), true);
});
test("网页匿名请求限制响应大小，拒绝非文本", async (t) => {
  const url = "https://example.com/";
  const responses = [
    [200, "text/html", "<title>Test</title>"],
    [200, "application/json", "a".repeat(300000)],
    [200, "image/jpeg", "binary"],
  ];
  const get = t.mock.method(https, "get", (target, options, callback) => {
    assert.equal(target.href, url);
    assert.equal(options.agent, false);
    assert.equal(typeof options.lookup, "function");
    assert.deepEqual(Object.keys(options.headers).sort(), ["Accept-Encoding", "User-Agent"]);
    const [statusCode, type, body] = responses.shift();
    const response = Readable.from([Buffer.from(body)]);
    response.statusCode = statusCode;
    response.headers = { "content-type": type };
    callback(response);
    return response;
  });
  assert.equal((await fetchPage({ url })).body.kind, "html");
  const long = await fetchPage({ url });
  assert.ok(long.truncated && long.body.content.length === 256 * 1024);
  await assert.rejects(fetchPage({ url }), /文本/);
  assert.equal(get.mock.callCount(), 3);
});
test("网页逐跳校验 HTTPS，保留查询参数，限制循环、次数和总超时", async (t) => {
  const url = "https://wttr.in/Shanghai?format=%D";
  const responses = [
    [301, "/next?format=%D"],
    [302, "?format=3#preview"],
    [303, "//weather.example.org/today"],
    [307, "./tomorrow"],
    [308, "https://weather.example.org/end"],
    [200],
  ];
  const requests = [];
  const stop = new AbortController();
  t.mock.method(https, "get", (target, options, callback) => {
    const [statusCode, location] = responses.shift();
    requests.push([target.href, options]);
    const response = Readable.from([Buffer.from(statusCode === 200 ? "final" : "intermediate")]);
    response.statusCode = statusCode;
    response.headers = { location, "content-type": "text/plain", "set-cookie": "secret=x" };
    if (location === "/cancel") stop.abort();
    callback(response);
    return response;
  });
  const page = await fetchPage({ url });
  assert.equal(page.url, "https://weather.example.org/end");
  assert.equal(page.body.content, "final");
  assert.deepEqual(
    requests.map(([href]) => href),
    [
      url,
      "https://wttr.in/next?format=%D",
      "https://wttr.in/next?format=3",
      "https://weather.example.org/today",
      "https://weather.example.org/tomorrow",
      page.url,
    ],
  );
  for (const [, options] of requests) {
    assert.equal(options.signal, requests[0][1].signal);
    assert.equal(options.lookup, requests[0][1].lookup);
    assert.equal(typeof options.lookup, "function");
    assert.deepEqual(Object.keys(options.headers).sort(), ["Accept-Encoding", "User-Agent"]);
  }
  for (const location of [
    undefined,
    "",
    "http://wttr.in",
    "https://10.1.1.1",
    "//localhost/private",
    "https://user:pass@host.example.org",
    "https://host.example.org:8080",
    "file:///tmp/data",
  ]) {
    const count = requests.length;
    responses.push([302, location]);
    await assert.rejects(fetchPage({ url }), /跳转/);
    assert.equal(requests.length, count + 1);
  }
  responses.push([302, "/two"], [302, url]);
  await assert.rejects(fetchPage({ url }), /循环/);
  for (let i = 0; i < 6; i++) responses.push([302, "/" + i]);
  await assert.rejects(fetchPage({ url }), /超过 5 次/);
  responses.push([307, "/cancel"]);
  await assert.rejects(fetchPage({ url }, stop.signal), { name: "AbortError" });
  assert.equal(responses.length, 0);
});
test("工作区只写回预期内容，拒绝重复提交和已变更的目标", (t) => {
  const { root, view } = sample(t);
  const path = join(root, "demo"),
    copy = join(view, "demo");
  writeFileSync(path, "original");
  const prepare = snapshot(root, view);
  const action = prepare("edit", { file_path: "demo", old_string: "original", new_string: "new" });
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
test("按模型直接传递 DSH input，未声明时仅使用文本", async (t) => {
  const { dir } = sample(t);
  const file = join(dir, "models.json");
  const model = { name: "Sample", model: "test", baseUrl: "https://example.org/v1" };
  const catalog = [
    { ...model, id: "default" },
    { ...model, id: "text", input: ["text"] },
    { ...model, id: "visual", input: ["text", "image"] },
  ];
  writeFileSync(file, JSON.stringify(catalog));
  const entries = models(file);
  const route = await providers(entries, dir, new AbortController().signal);
  t.after(() => route.close());
  const providersById = Object.entries(route.providers);
  assert.deepEqual(
    providersById.map(([, p]) => p.models[0].input),
    [["text"], ["text"], ["text", "image"]],
  );
  for (const input of [true, "image", ["text", "unknown"]]) {
    writeFileSync(file, JSON.stringify([{ ...model, id: "invalid", input }]));
    assert.throws(() => models(file), /模型配置无效/);
  }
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
test("网关仅开放 DSH 权限目录、权限命令和新会话默认权限", async () => {
  const gateway = { prepareInvocation: () => true };
  restrict(gateway);
  const command = (line, submittedAttachments = []) =>
    gateway.prepareInvocation({
      namespace: "commands",
      method: "execute",
      args: { agentId: "test", line, submittedAttachments },
    });
  const op = (value) => ({ op: "set", path: ["defaultPreset"], value });
  const mutate = (ops, ns = "permission", expectedRevision = 0) =>
    gateway.prepareInvocation({
      namespace: "settings",
      method: "mutate",
      args: { ns, ops, expectedRevision },
    });
  assert.equal(await gateway.prepareInvocation({ namespace: "permissionPresets", method: "catalog" }), true);
  assert.equal(await command("/permission"), true);
  for (const mode of ["read-only", "workspace-write", "danger-full-access"]) {
    assert.equal(await command("/permission " + mode), true);
    assert.equal(await mutate([op(mode)]), true);
  }
  for (const line of ["/other", "/permission unknown", "/permission read-only\n/other"])
    await assert.rejects(command(line));
  await assert.rejects(command("/permission read-only", [{}]));
  const change = op("read-only");
  await assert.rejects(mutate([change], "models"));
  await assert.rejects(mutate([change], "permission", null));
  await assert.rejects(mutate([op("unknown")]));
  await assert.rejects(mutate([change, change]));
  await assert.rejects(mutate([{ ...change, path: ["another"] }]));
  await assert.rejects(mutate([{ ...change, op: "remove" }]));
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

test("公开 HTTPS 读取遵循 DSH 当前决定，保留原生拒绝和审批", async () => {
  const hooks = {};
  let mode;
  install({
    permissionPresets: { current: () => mode },
    on(id, handler) {
      hooks[id] = handler;
    },
  });
  const agent = { session: { header: { cwd: process.cwd() } } };
  const call = (callId) => ({
    agent,
    callId,
    name: "web_fetch",
    arguments: { url: "https://wttr.in/Shanghai?format=3" },
  });
  const pre = hooks["tools/pre-execute"];
  const allow = () => ({ kind: "allow" });
  for (mode of ["read-only", "workspace-write", "danger-full-access"]) {
    const exec = call(mode);
    assert.equal((await pre(exec, allow)).kind, "allow");
    assert.equal(await hooks["tools/execute"](exec, () => "ok"), "ok");
    assert.equal((await pre(call("deny"), () => ({ kind: "deny" }))).kind, "deny");
  }
  mode = "workspace-write";
  const pending = call("ask");
  const ask = { kind: "ask", reason: "native policy" };
  assert.deepEqual(await pre(pending, () => ask), ask);
  await assert.rejects(hooks["tools/execute"](pending, () => "unexpected"));
  mode = "unknown";
  assert.equal((await pre(call("other"), allow)).kind, "deny");
});
test("桌面审批只接受首个决定，过期、切换权限、拒绝、停止或重启后均失效", async (t) => {
  const { dir } = sample(t);
  let mode = "workspace-write";
  const hooks = {},
    ctx = {
      permissionPresets: { current: () => mode },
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
  install(ctx);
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
    const exec = {
      agent,
      name: "desktop_read",
      callId,
      arguments: { operation: "list", path: "." },
      signal: abort.signal,
    };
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
  const changed = await request("changed");
  await changed.decide("allowed-once");
  mode = "read-only";
  await assert.rejects(changed.dispatch());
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
  install(ctx);
  assert.equal(await restart.decide("allowed-once"), "rejected");
  await assert.rejects(restart.dispatch());
  assert.equal(runs, 1);
});
