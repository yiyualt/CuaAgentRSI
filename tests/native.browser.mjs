import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  existsSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { prepare, lock, source } from "../scripts/source.mjs";
import { web } from "../scripts/web.mjs";

const load = (file) => readFileSync(file, "utf8");
const editor = (page) => page.locator('[data-composer-input="true"][contenteditable="true"]:visible').last();
const submit = async (page, text) => {
  await editor(page).fill(text);
  await editor(page).press("Enter");
};
const allow = (page) => page.getByRole("button", { name: "Allow once", exact: true });
const visible = (page, text) => page.getByText(text, { exact: true }).last().waitFor({ state: "visible" });

test("原生 Web、会话、审批与侧栏插件", { timeout: 1200000 }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "01CuaBrowser-")));
  const workspace = join(dir, "project"),
    desktop = join(dir, "01Desktop"),
    desktopText = randomUUID(),
    data = join(dir, "data"),
    file = join(workspace, "demo.txt"),
    marker = randomUUID(),
    key = randomUUID();
  mkdirSync(workspace);
  mkdirSync(desktop);
  writeFileSync(join(desktop, "note.txt"), desktopText);
  writeFileSync(join(desktop, "config.local.json"), key);
  mkdirSync(data);
  writeFileSync(file, "bad " + marker);
  writeFileSync(join(data, "legacy.json"), "legacy", { mode: 0 });
  writeFileSync(join(workspace, ".env"), key);
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ scripts: { test: "node check.js" } }));
  writeFileSync(
    join(workspace, "check.js"),
    'console.log("TEST_OK",Object.keys(process.env).filter(k=>k.startsWith("CUA_")).length)',
  );
  const events = [],
    requests = [];
  let action,
    answer,
    aborted = false;
  const fake = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    requests.push({ body, auth: req.headers.authorization });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish_reason = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    const prompt = body.messages.at(-1);
    if (prompt.role === "tool") events.push(prompt.content);
    if (action && prompt.role === "user") {
      const [name, args] = action;
      send({
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_" + randomUUID(),
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      });
      send({}, "tool_calls");
    } else {
      const reply = answer;
      send({ role: "assistant", content: "start-", reasoning_content: "SECRET_REASONING" });
      if (reply === "hold") {
        res.once("close", () => {
          aborted = true;
        });
        return;
      }
      await delay(350);
      send({ content: reply });
      send({}, "stop");
    }
    if (body.model === "alpha-task" || body.stream_options?.include_usage) {
      const usage = { prompt_tokens: 80, completion_tokens: 10, total_tokens: 90 };
      res.write("data: " + JSON.stringify({ model: body.model, choices: [], usage }) + "\n\n");
    }
    res.end("data: [DONE]\n\n");
  });
  fake.listen(0, "127.0.0.1");
  await once(fake, "listening");
  const conf = join(dir, "models.json");
  writeFileSync(
    conf,
    JSON.stringify(
      ["alpha", "beta"].map((id) => ({
        id,
        name: id,
        model: id + "-task",
        baseUrl: "http://127.0.0.1:" + fake.address().port + "/v1",
        apiKeyEnv: "TEST_SECRET",
        deepseekThinking: id === "beta",
        includeUsage: id === "beta",
        maxTokens: 1234,
        contextWindow: 8192,
        timeoutSec: 30,
      })),
    ),
  );
  let browser, close, origin;
  let release;
  t.after(async () => {
    try {
      await browser?.close();
      await close?.();
    } finally {
      fake.closeAllConnections();
      fake.close();
      release?.();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  release = lock();
  const pin = await prepare(false, new AbortController().signal);
  const artifact = join(source, "apps/web/dist/index.html"),
    mtime = statSync(artifact).mtimeMs;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: "en-US" });
  const env = {
    WORKSPACE: workspace,
    CUA_AGENT_RSI_DESKTOP: desktop,
    CUA_AGENT_RSI_DATA: data,
    CUA_AGENT_RSI_NO_OPEN: "1",
    CUA_AGENT_RSI_PORT: "0",
    CUA_AGENT_RSI_MODELS: conf,
    TEST_SECRET: key,
  };
  async function launch(withPlugin) {
    const abort = new AbortController();
    const ready = Promise.withResolvers();
    const task = web(pin, abort.signal, {
      env,
      plugins: withPlugin
        ? [{ id: "trajectory", name: join(import.meta.dirname, "trajectory/host.mjs") }]
        : [],
      onReady: ready.resolve,
      debug: (line) => {
        if (!line.startsWith("RPC ") && !line.includes("dsh web:")) console.log(line.slice(0, 170));
      },
    });
    task.catch(ready.reject);
    close = () => {
      abort.abort();
      return task;
    };
    const { url } = await ready.promise;
    origin = new URL(url).origin;
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => console.log("browser", e.message.slice(0, 180)));
    await page.goto(url);
    await editor(page).waitFor();
    assert.equal(await page.getByText("Test trajectory", { exact: true }).count(), withPlugin ? 1 : 0);
    return page;
  }
  let page = await launch(true);
  const traces = async (p = page, path = "traces") =>
    p.evaluate(async (path) => {
      const r = await fetch("/api/cua/" + path);
      if (!r.ok) throw Error("Trace response " + r.status);
      return r.json();
    }, path);
  assert.equal((await traces()).items.length, 0);
  assert.equal((await fetch(origin + "/api/cua/traces")).ok, false);
  const command = (command) => ["bash", { command, description: "test" }];
  async function issue(name, tool, decision, target) {
    console.log("测试", name);
    action = tool;
    answer = name;
    await submit(page, name);
    if (decision) {
      await allow(page).waitFor();
      assert.ok((await page.locator("[data-approval-key]").innerText()).includes(target));
      await decision();
    }
    await visible(page, "start-" + name);
    return events.at(-1);
  }
  const reject = () => page.getByRole("button", { name: "Reject", exact: true }).click();
  const accept = () => allow(page).click();
  const access = (mode) => page.getByRole("button", { name: "Access mode, current: " + mode, exact: true });
  async function switchMode(from, to) {
    await access(from).click();
    await page.getByText(to, { exact: true }).last().click();
    if (to === "Full access") {
      await page.getByText("I understand the risks and want to continue", { exact: true }).click();
      await page.getByRole("button", { name: "Enable Full access", exact: true }).click();
    }
    await access(to).waitFor();
  }
  async function defaults(from, to) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await visible(page, "Default session permission");
    const button = (mode) => page.getByRole("button", { name: mode, exact: true }).last();
    await button(from).waitFor();
    if (to) {
      await button(from).click();
      await page.getByText(to, { exact: true }).last().click();
      await button(to).waitFor();
    }
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    await editor(page).waitFor();
  }
  await access("Workspace Write").waitFor();
  const list = ["desktop_read", { operation: "list", path: "." }];
  const note = ["desktop_read", { operation: "read", path: "note.txt" }];
  const read = ["read", { file_path: "demo.txt" }];
  assert.match(await issue("search", ["glob", { pattern: "*.txt" }]), /demo.txt/);
  assert.ok((await issue("grep-demo", ["grep", { pattern: "bad" }])).includes(marker));
  assert.ok((await issue("read-demo", read)).includes(marker));
  assert.equal(requests[0].auth, "Bearer " + key);
  assert.deepEqual(requests[0].body.tools.map((x) => x.function.name).sort(), [
    "bash",
    "desktop_read",
    "edit",
    "glob",
    "grep",
    "read",
    "web_fetch",
    "write",
  ]);
  assert.equal(requests[0].body.max_tokens, 1234);
  assert.equal(requests[0].body.stream_options, undefined);
  assert.equal(requests[0].body.thinking.type, "disabled");
  assert.ok(!JSON.stringify(requests.map((x) => x.body)).includes(key));
  assert.doesNotMatch(await issue("decline", list, reject, "列出目录中的名称"), /note.txt/);
  const names = await issue(
    "desktop-list",
    list,
    async () => {
      assert.equal(await page.getByText("Remember my choice").count(), 0);
      await accept();
    },
    "列出目录中的名称",
  );
  assert.match(names, /note.txt/);
  assert.doesNotMatch(names, /config.local|01Desktop/);
  assert.ok(!JSON.stringify(requests).includes(desktopText));
  await page.getByText("RSI", { exact: true }).click();
  const panel = page.locator(".cua-rsi");
  await panel.getByText("第 5 轮", { exact: true }).waitFor();
  const firstPage = await traces();
  assert.equal(firstPage.items.length, 5);
  const latest = firstPage.items[0];
  const tracePath = "trace?traceId=" + latest.traceId;
  const record = await traces(page, tracePath);
  assert.equal(record.summary.usage.total, 180);
  assert.equal(record.steps[0].tools[0].outcome, "ok");
  assert.equal(record.steps[0].tools[0].approvals[0].outcome, "allowed-once");
  assert.ok(record.steps[0].attempts[0].durationMs >= 0 && record.steps[0].attempts[0].durationMs !== null);
  assert.equal(record.version.harness.commit, pin.commit);
  assert.equal(record.summary.models[0], "alpha-task");
  assert.equal(
    (await traces(page, "trace?traceId=" + firstPage.items[1].traceId)).steps[0].tools[0].outcome,
    "rejected",
  );
  await panel.getByText("第 5 轮", { exact: true }).click();
  await panel.getByText("耗时最长", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "第 1 步", exact: true }).first().click();
  await panel.getByText("desktop_read · 执行成功", { exact: true }).waitFor();
  await panel.getByText("版本与配置", { exact: true }).click();
  for (const secret of [marker, key, "SECRET_REASONING", "demo.txt", workspace, conf]) {
    assert(!JSON.stringify(record).includes(secret));
    assert(!(await panel.innerText()).includes(secret));
  }
  await panel.getByRole("button", { name: "返回原会话" }).click();
  await editor(page).waitFor();
  await page.getByText("Test trajectory", { exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="summary"]')?.innerText.includes("allowed-once"),
  );
  const result = JSON.parse(await page.getByTestId("summary").innerText());
  assert.equal(result.commit, pin.commit);
  assert.equal(result.end, "completed");
  assert.deepEqual(result.tools, [{ tool: "desktop_read", approval: "allowed-once", result: "ok" }]);
  assert.ok(!JSON.stringify(result).includes(marker));
  await page.getByText("search", { exact: true }).first().click();
  await editor(page).waitFor();
  const change = ["edit", { file_path: "demo.txt", old_string: "bad", new_string: "good" }];
  await switchMode("Workspace Write", "Read Only");
  await issue("read-only-edit", change);
  await issue("read-only-write", ["write", { file_path: "blocked.txt", content: "blocked" }]);
  assert.equal(existsSync(join(workspace, "blocked.txt")), false);
  assert.equal(load(file), "bad " + marker);
  assert.ok((await issue("read-only-read", read)).includes(marker));
  await submit(page, "/permission workspace-write");
  await access("Workspace Write").waitFor();
  await issue("modify", change);
  assert.equal(load(file), "good " + marker);
  if (process.platform === "darwin") {
    assert.match(await issue("run-test", command("npm test")), /TEST_OK 0/);
    assert.match(await issue("same-command", command("npm test")), /TEST_OK 0/);
  }
  writeFileSync(file, "someone else");
  await issue("changed", ["write", { file_path: "demo.txt", content: "unsafe" }]);
  assert.equal(load(file), "someone else");
  const draft = join(workspace, "draft.txt");
  const replay = page.waitForRequest((r) => r.url().endsWith("/api/session/prompt"));
  await issue("write-file", ["write", { file_path: "draft.txt", content: "created" }]);
  const request = await replay;
  const before = requests.length;
  const replayResult = await page.evaluate(
    async ({ body, headers }) => {
      const r = await fetch("/api/session/prompt", { method: "POST", headers, body });
      return [r.ok, (await r.text()).includes('"accepted":true')];
    },
    { body: request.postData(), headers: request.headers() },
  );
  assert.deepEqual(replayResult, [true, true]);
  await delay(250);
  assert.equal(requests.length, before);
  assert.equal(load(draft), "created");
  assert.doesNotMatch(await issue("invalid", ["read", { file_path: ".env" }]), new RegExp(key));
  assert.ok((await issue("desktop-text", note, accept, "桌面/note.txt")).includes(desktopText));
  assert.equal(existsSync(join(workspace, "note.txt")), false);
  const readTrace = await traces(page, "trace?traceId=" + (await traces()).items[0].traceId);
  assert.equal(readTrace.steps[0].tools[0].name, "desktop_read");
  assert.equal(readTrace.steps[0].tools[0].approvals[0].outcome, "allowed-once");
  assert.ok(!JSON.stringify(readTrace).includes(desktopText));
  await issue("invalid-web", ["web_fetch", { url: "https://127.0.0.1/" }]);
  const webTrace = await traces(page, "trace?traceId=" + (await traces()).items[0].traceId);
  assert.equal(webTrace.steps[0].tools[0].name, "web_fetch");
  assert.equal(webTrace.steps[0].tools[0].outcome, "failed");
  assert.equal(webTrace.steps[0].tools[0].approvals.length, 0);
  await switchMode("Workspace Write", "Full access");
  assert.ok((await issue("full-desktop", note)).includes(desktopText));
  const fullTrace = await traces(page, "trace?traceId=" + (await traces()).items[0].traceId);
  assert.equal(fullTrace.steps[0].tools[0].approvals.length, 0);
  await page.reload();
  await visible(page, "start-full-desktop");
  await access("Full access").waitFor();
  await switchMode("Full access", "Workspace Write");
  await defaults("Workspace Write", "Read Only");
  await access("Workspace Write").waitFor();
  await page.getByRole("button", { name: "Select model, current alpha", exact: true }).click();
  await page.getByText("Model", { exact: true }).last().click();
  await page.getByText("beta", { exact: true }).last().click();
  await page.getByRole("button", { name: "Select model, current beta", exact: true }).waitFor();
  await issue("recall");
  assert.equal(requests.at(-1).body.model, "beta-task");
  assert.equal(requests.at(-1).body.thinking.type, "enabled");
  assert.equal(requests.at(-1).body.stream_options.include_usage, true);
  const beta = (await traces()).items[0];
  assert.deepEqual(beta.models, ["beta-task"]);
  assert.notEqual(beta.versionId, latest.versionId);
  assert.equal(beta.usage.total, 90);
  assert.ok(JSON.stringify(requests.at(-1).body.messages).includes(marker));
  assert.ok(!(await page.locator("body").innerText()).includes("SECRET_REASONING"));
  await page.close();
  await close();
  page = await launch(false);
  assert.deepEqual(await traces(page, tracePath), record);
  await page.getByText("search", { exact: true }).first().click();
  await visible(page, "start-recall");
  await issue("after-restart");
  await access("Workspace Write").waitFor();
  await defaults("Read Only");
  await issue("after-restart-desktop", list, accept, "列出目录中的名称");
  assert.ok(JSON.stringify(requests.at(-1).body.messages).includes(marker));
  await page.getByText("New Session", { exact: true }).first().click();
  await visible(page, "Into the Unknown");
  await page.getByRole("button", { name: "Select model, current alpha", exact: true }).waitFor();
  await access("Read Only").waitFor();
  await issue("new-session-write", ["write", { file_path: "forbidden.txt", content: "blocked" }]);
  assert.equal(existsSync(join(workspace, "forbidden.txt")), false);
  assert.doesNotMatch(await issue("separate-session", list, reject, "列出目录中的名称"), /note.txt/);
  action = undefined;
  answer = "hold";
  await submit(page, "stop-this");

  await visible(page, "start-");
  assert.ok(!JSON.stringify(requests.at(-1).body.messages).includes(marker));
  const other = await context.newPage();
  await other.goto(origin);
  await other.getByText("search", { exact: true }).first().click();
  answer = "parallel";
  await submit(other, "parallel");
  await visible(other, "start-parallel");
  const running = (await traces(other, "traces?status=running")).items;
  assert.equal(running.length, 1);
  assert.notEqual(running[0].sessionId, latest.sessionId);
  await page.getByRole("button", { name: /stop/i }).last().click();
  await delay(500);
  assert.ok(aborted);
  const stopped = await traces(page, "trace?traceId=" + running[0].traceId);
  assert.equal(stopped.summary.status, "aborted");
  assert.equal(stopped.summary.userStopped, true);
  assert.equal(stopped.summary.usage.total, null);
  assert.ok(
    (await traces(other, "traces?sessionId=" + latest.sessionId)).items.every(
      (s) => s.sessionId === latest.sessionId,
    ),
  );
  assert.equal((await traces(other, "traces?status=running")).items.length, 0);
  await other.reload();
  await visible(other, "start-parallel");
  assert.equal(statSync(artifact).mtimeMs, mtime);
  assert.equal(statSync(join(data, "legacy.json")).size, 6);
  assert.ok(!existsSync(join(workspace, ".git")));
});
