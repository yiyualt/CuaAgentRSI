import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  chmodSync,
  readdirSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { lock, prepare } from "../scripts/source.mjs";
import { web } from "../scripts/web.mjs";
import { openStore } from "../rsi/trajectory/store.mjs";

test("RSI 分页、原生工具、多步用量、异常中断、禁用和故障隔离", { timeout: 180000 }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "01TraceBrowser-")));
  const workspace = join(dir, "project"),
    conf = join(dir, "models.json"),
    secret = randomUUID();
  const logs = [];
  let service,
    browser,
    release,
    scenario,
    requests = 0,
    step = 0;
  const model = createServer(async (req, res) => {
    for await (const data of req) {
    } // Drain the synthetic request without logging any payload.
    requests++;
    step++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const frame = (payload) =>
      res.write("data: " + JSON.stringify({ model: "trace-local", ...payload }) + "\n\n");
    const send = (delta, finish_reason = null) => frame({ choices: [{ index: 0, delta, finish_reason }] });
    const call = (index, name, args) => ({
      index,
      id: "call_" + randomUUID(),
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    });
    if (scenario === "pause") {
      send({ role: "assistant", content: "still-running" });
      return;
    }
    const multi = scenario === "multi" && step < 3;
    if (multi) {
      const calls = [call(0, "read", { file_path: "demo.txt" })];
      if (step === 1) calls.push(call(1, "glob", { pattern: "*.txt" }));
      send({ role: "assistant", tool_calls: calls });
    } else send({ role: "assistant", content: "answer-" + scenario, reasoning_content: secret });
    send({}, multi ? "tool_calls" : "stop");
    const total = scenario === "multi" ? [220, 160, 300][step - 1] : scenario === "zero" ? 0 : 80;
    if (scenario !== "missing")
      frame({
        choices: [],
        usage: {
          prompt_tokens: Math.max(0, total - 10),
          completion_tokens: Math.min(total, 10),
          total_tokens: total,
        },
      });
    res.end("data: [DONE]\n\n");
  });
  t.after(async () => {
    try {
      await browser?.close();
      await service?.stop();
    } finally {
      model.closeAllConnections();
      model.close();
      release?.();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  mkdirSync(workspace);
  writeFileSync(join(workspace, "demo.txt"), secret);
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  writeFileSync(
    conf,
    JSON.stringify([
      {
        id: "test",
        name: "Trace sample",
        model: "trace-local",
        baseUrl: "http://127.0.0.1:" + model.address().port + "/v1",
        contextWindow: 8192,
        maxTokens: 1024,
      },
    ]),
  );
  release = lock();
  const pin = await prepare(false, new AbortController().signal);
  browser = await chromium.launch({ headless: true });
  const editor = (p) => p.locator('[data-composer-input="true"][contenteditable="true"]:visible').last();
  async function launch(enabled = true) {
    const abort = new AbortController(),
      ready = Promise.withResolvers();
    const task = web(pin, abort.signal, {
      env: {
        WORKSPACE: workspace,
        CUA_AGENT_RSI_MODELS: conf,
        CUA_AGENT_RSI_DATA: join(dir, "data"),
        CUA_AGENT_RSI_PORT: "0",
        CUA_AGENT_RSI_NO_OPEN: "1",
        CUA_AGENT_RSI_TRACE: enabled ? "1" : "0",
      },
      onReady: ready.resolve,
      debug: (line) => logs.push(line),
    });
    task.catch(ready.reject);
    const page = await browser.newPage({ locale: "en-US" });
    page.setDefaultTimeout(12000);
    service = {
      page,
      async stop(kill = false) {
        if (kill) {
          process.kill(service.pid, "SIGKILL");
          await assert.rejects(task, /DSH Web/);
        } else {
          abort.abort();
          await task;
        }
        await page.close();
        service = null;
      },
    };
    const { url, home, pid } = await ready.promise;
    Object.assign(service, { url, home, pid });
    await page.goto(url);
    await editor(page).waitFor();
    assert.equal(await page.getByText("RSI", { exact: true }).count(), enabled ? 1 : 0);
    return page;
  }
  async function issue(name) {
    const p = service.page;
    scenario = name;
    step = 0;
    await editor(p).fill("request-" + name);
    await editor(p).press("Enter");
    await p
      .getByText(name === "pause" ? "still-running" : "answer-" + name, { exact: true })
      .last()
      .waitFor();
  }
  const get = async (path = "traces") =>
    service.page.evaluate(async (path) => {
      const r = await fetch("/api/cua/" + path);
      return { status: r.status, data: r.ok ? await r.json() : null };
    }, path);
  const detail = async (id) => (await get("trace?traceId=" + id)).data;
  const items = async () => (await get()).data.items;
  const page = await launch(),
    home = service.home;
  const origin = new URL(service.url).origin;
  // No login and an invalid login are both denied by the native carrier.
  for (const headers of [{}, { authorization: "Bearer expired", cookie: "token=expired" }])
    assert.equal((await fetch(origin + "/api/cua/traces", { headers })).ok, false);
  assert.equal((await get("traces?limit=51")).status, 400);
  assert.equal((await get("trace?traceId=" + randomUUID())).status, 404);
  assert.equal(
    await page.evaluate(async () => (await fetch("/api/cua/traces", { method: "POST" })).ok),
    false,
  );
  await issue("multi");
  const first = (await items())[0];
  assert.equal(first.modelCalls, 3);
  assert.equal(first.toolCalls, 3);
  assert.equal(first.usage.total, 680);
  const captured = await detail(first.traceId);
  assert.ok(captured.steps[0].attempts[0].config.prompt);
  assert.ok(captured.steps[0].attempts[0].config.tools);
  assert.deepEqual(captured.steps[0].tools.map((t) => t.name).sort(), ["glob", "read"]);
  assert.deepEqual(captured.mostTokens.steps, [3]);
  assert.equal(requests, 3);
  await issue("missing");
  await issue("zero");
  for (const row of (await items()).slice(0, 2)) assert.equal(row.usage.total, null);
  for (let i = 4; i <= 16; i++) await issue("round" + i);
  await page.getByText("RSI", { exact: true }).click();
  const panel = page.locator(".cua-rsi");
  await panel.getByText("第 16 轮", { exact: true }).waitFor();
  const toolbar = panel.locator(".toolbar");
  assert.deepEqual(await panel.getByLabel("全部状态").locator("option").allTextContents(), [
    "全部状态",
    "运行中",
    "已结束",
    "已取消",
    "异常",
  ]);
  for (const width of [720, 320]) {
    await panel.evaluate((el, size) => (el.style.width = size + "px"), width);
    const [heading, sessions, status, refresh] = await Promise.all(
      ["h1", "label:first-child select", "label:last-child select", "button"].map((selector) =>
        toolbar.locator(selector).boundingBox(),
      ),
    );
    assert.equal(sessions.width, status.width);
    assert.equal(sessions.y, status.y);
    assert.equal(sessions.height, refresh.height);
    assert.ok(Math.abs(heading.y - refresh.y) < 3);
    assert.equal(sessions.y > heading.y + heading.height, width === 320);
    assert.ok(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  await panel.evaluate((el) => el.style.removeProperty("width"));
  await panel.getByLabel("全部状态").selectOption("abnormal");
  await panel.getByText("没有符合条件的轨迹").waitFor();
  await panel.getByLabel("全部状态").selectOption("aborted");
  await panel.getByText("没有符合条件的轨迹").waitFor();
  await panel.getByLabel("全部状态").selectOption("");
  await panel.getByLabel("全部会话").selectOption(first.sessionId);
  await panel.getByText("下一页", { exact: true }).click();
  await panel.getByText("第 1 轮", { exact: true }).click();
  await panel.getByText("680", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "第 3 步" }).last().click();
  await panel.getByText("300 Token", { exact: true }).waitFor();
  await panel.getByText("返回原会话").click();
  await issue("pause");
  const running = (await items())[0];
  assert.equal(running.status, "running");
  const before = requests;
  await service.stop(true);
  await launch();
  let old;
  for (let i = 0; i < 40; i++) {
    old = await detail(running.traceId);
    if (old?.summary.status === "interrupted") break;
    await delay(100);
  }
  assert.equal(old?.summary.status, "interrupted");
  assert.equal(old.summary.durationMs, null);
  assert.deepEqual(await detail(first.traceId), captured);
  assert.equal(requests, before);
  await service.stop();
  const traceDir = join(home, "rsi");
  const offline = openStore(home, { readOnly: true });
  assert.deepEqual(offline.readTrace(first.traceId), captured);
  offline.close();
  await launch(false);
  assert.notEqual((await get()).status, 200);
  await issue("off");
  await service.stop();
  chmodSync(traceDir, 0o755);
  const failed = await launch();
  assert.equal((await get()).status, 503);
  await issue("unavailable");
  await failed.getByText("RSI", { exact: true }).click();
  await failed.getByText(/轨迹采集或查询暂不可用/).waitFor();
  await service.stop();
  chmodSync(traceDir, 0o700);
  await launch();
  assert.equal((await items()).length, 17);
  await issue("on");
  assert.equal((await items()).length, 18);
  assert.deepEqual(await detail(first.traceId), captured);
  assert.equal(requests, before + 3);
  assert.equal((await items()).filter((s) => s.status === "interrupted").length, 1);
  for (const name of readdirSync(traceDir)) {
    const path = join(traceDir, name);
    assert.equal(statSync(path).mode & 0o077, 0);
    assert(!readFileSync(path).includes(secret));
  }
  assert(!JSON.stringify(captured).includes(secret));
  assert(!logs.join("").includes(secret));
});
