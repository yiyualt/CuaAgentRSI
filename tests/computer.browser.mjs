import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, realpathSync, readFileSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { web } from "../scripts/web.mjs";
import { lock, prepare } from "../scripts/source.mjs";
import { randomUUID } from "node:crypto";

test(
  "原生 CUA 开关、应用授权、两应用操作和轨迹（模拟辅助程序）",
  { skip: process.platform !== "darwin", timeout: 1200000 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "01CuaNative-")));
    const workspace = join(root, "01Workspace"),
      file = join(root, "catalog.json");
    mkdirSync(workspace);
    const requests = [],
      outputs = [];
    let guidance,
      receivedImage = false;
    const actions = [];
    const fake = createServer(async (req, res) => {
      let s = "";
      for await (const b of req) s += b;
      const body = JSON.parse(s);
      receivedImage ||= body.messages.some(
        (m) =>
          Array.isArray(m.content) &&
          m.content.some(
            (part) => part.type === "image_url" && part.image_url?.url?.startsWith("data:image/"),
          ),
      );
      if (body.tools.some((t) => t.function.name === "cua"))
        guidance = body.messages.find((m) => m.role === "system")?.content;
      requests.push(body.tools.map((t) => t.function));
      const message = body.messages.at(-1);
      if (message.role === "tool") outputs.push(message.content);
      const args = actions.shift();
      const delta = args
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: randomUUID(),
                type: "function",
                function: { name: "cua", arguments: JSON.stringify(args) },
              },
            ],
          }
        : { role: "assistant", content: "FINISHED" };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [d, finish_reason] of [
        [delta, null],
        [{}, args ? "tool_calls" : "stop"],
      ])
        res.write(
          "data: " +
            JSON.stringify({ model: body.model, choices: [{ index: 0, delta: d, finish_reason }] }) +
            "\n\n",
        );
      res.end("data: [DONE]\n\n");
    });
    let browser, close, release;
    t.after(async () => {
      try {
        await browser?.close();
        await close?.();
      } finally {
        fake.closeAllConnections();
        fake.close();
        release?.();
        rmSync(root, { recursive: true, force: true });
      }
    });
    fake.listen(0, "127.0.0.1");
    await once(fake, "listening");
    writeFileSync(
      file,
      JSON.stringify([
        {
          id: "fixture",
          model: "test",
          name: "Fixture",
          baseUrl: "http://127.0.0.1:" + fake.address().port + "/v1",
        },
      ]),
    );
    release = lock();
    const pin = await prepare(false, new AbortController().signal);
    browser = await chromium.launch();
    let page, home, url;
    const button = (name) => page.getByRole("button", { name, exact: true });
    async function launch({ unavailable = false, screenRecording = false } = {}) {
      const abort = new AbortController(),
        ready = Promise.withResolvers();
      const task = web(pin, abort.signal, {
        env: {
          WORKSPACE: workspace,
          CUA_AGENT_RSI_MODELS: file,
          CUA_AGENT_RSI_DATA: join(root, "02Data"),
          CUA_AGENT_RSI_NO_OPEN: "1",
          CUA_AGENT_RSI_PORT: "0",
        },
        overrides: unavailable
          ? [{ id: "cua-macos", config: { helperPath: "relative-path-rejected-before-spawn" } }]
          : [
              { id: "cua-macos", disabled: true },
              {
                id: "cua-runtime",
                insert: [
                  {
                    id: "test-computer",
                    name: join(import.meta.dirname, "computer-provider.mjs"),
                    config: { screenRecording },
                    inject: ["cuaEnabled"],
                  },
                ],
              },
            ],
        onReady: ready.resolve,
        debug: (l) => {
          if (!l.includes("dsh web:")) console.log(l.slice(0, 200));
        },
      });
      task.catch(ready.reject);
      close = () => {
        abort.abort();
        return task;
      };
      ({ url, home } = await ready.promise);
      page = await (await browser.newContext({ locale: "zh-CN" })).newPage();
      page.setDefaultTimeout(12000);
      await page.goto(url);
    }
    const prompt = async (text) => {
      const edit = page.locator('[data-composer-input="true"][contenteditable="true"]:visible').last();
      await edit.fill(text);
      await edit.press("Enter");
    };
    const card = async () => {
      await button("插件").click();
      return page.locator('[data-plugin-item="ui-cua"]').getByRole("switch");
    };
    try {
      await launch();
      const sw = await card();
      assert.equal(await sw.getAttribute("aria-checked"), "false");
      await sw.click();
      await page
        .locator('[data-plugin-item="ui-cua"] [role="switch"][aria-checked="true"]')
        .waitFor({ timeout: 20000 });
      assert.equal(await sw.getAttribute("aria-checked"), "true");
      await page.close();
      await close();
      await launch({ unavailable: true });
      await prompt("unavailable");
      await page.getByText("FINISHED", { exact: true }).waitFor();
      assert.equal(requests.at(-1).length, 8);
      await page.close();
      await close();
      await launch();
      await page.getByText("新会话", { exact: true }).first().click();
      const app = (selector) => ({ method: "getApp", params: { selector } });
      const read = (appHandle) => ({ method: "getState", params: { appHandle, windowId: "w" } });
      actions.push(
        { method: "getCapabilities", params: {} },
        app("Browser"),
        read("Browser"),
        { method: "click", params: { appHandle: "Browser", windowId: "w", snapshotId: "s", elementId: "1" } },
        read("Browser"),
        app("Notes"),
        read("Notes"),
        { method: "typeText", params: { appHandle: "Notes", windowId: "w", text: "PRIVATE_CODE" } },
        read("Notes"),
      );
      await prompt("testing");
      await button("知道了").waitFor();
      assert.match(readFileSync(join(home, "observed.log"), "utf8"), /permissionStatus/);
      await button("知道了").click();
      await button("允许").click();
      await page.locator("[data-approval-key]").getByText("Notes", { exact: true }).waitFor();
      await button("允许").click();
      const done = (n) => page.getByText("FINISHED", { exact: true }).nth(n).waitFor();
      await done(0);
      const latest = async () => {
        await page.waitForFunction(async () => {
          const list = await (await fetch("/api/cua/traces")).json();
          return list.items[0]?.status === "completed";
        });
        return page.evaluate(async () => {
          const query = async (path) => (await fetch("/api/cua/" + path)).json();
          return query("trace?traceId=" + (await query("traces")).items[0].traceId);
        });
      };
      const trace = await latest();
      const [first, ...tools] = trace.steps.flatMap((s) => s.tools);
      assert.equal(first.method, "getCapabilities");
      assert.equal(first.outcome, "ok");
      const reported = JSON.parse(outputs[0]);
      assert.equal(reported.permissions.accessibility, true);
      assert.equal(reported.permissions.screenRecording, false);
      assert.ok(reported.methods.includes("getState"));
      assert.doesNotMatch(outputs[0], /screenshot|toggleMouse|sendKeyEvent/i);
      assert.match(guidance, /Use cua with method getState/);
      assert.doesNotMatch(guidance, /getScreenshot\(|## Screenshots/);
      assert.deepEqual(
        tools.map((t) => t.method),
        ["getApp", "getState", "click", "getState", "getApp", "getState", "typeText", "getState"],
      );
      assert.ok(tools.every((t) => t.outcome === "ok" && t.operations.length === 1));
      assert.deepEqual(
        tools.flatMap((t) => t.approvals.map((a) => [a.category, a.outcome, a.scope])),
        Array(2).fill(["application", "allowed-once", "session"]),
      );
      assert.equal(tools[2].operations[0].application, 1);
      assert.equal(tools[2].dispatched, true);
      assert.equal(tools[3].readback, true);
      assert.equal(tools[7].readback, true);
      assert.equal(tools[6].operations[0].application, 2);
      assert.match(outputs.at(-1), /PRIVATE_CODE/);
      assert.doesNotMatch(JSON.stringify(trace), /PRIVATE_/);
      assert.doesNotMatch(readFileSync(join(home, "rsi", "trajectory.sqlite"), "latin1"), /PRIVATE_/);
      const cua = requests.at(-1).find((f) => f.name === "cua");
      assert.doesNotMatch(JSON.stringify(cua), /screenshot|toggleMouse|sendKeyEvent/i);
      assert.match(JSON.stringify(cua.parameters), /"relative":\{[^{}]*"const":true/);
      const review = await page.context().newPage();
      await review.goto(new URL(url).origin);
      await review.getByText("RSI", { exact: true }).click();
      const panel = review.locator(".cua-rsi");
      await panel.getByText("第 1 轮", { exact: true }).first().click();
      await panel
        .getByText(/电脑操作 · 操作后回读/)
        .first()
        .waitFor({ state: "attached", timeout: 6000 });
      const details = await panel.textContent();
      assert.match(details, /应用授权 · 本次会话允许/);
      assert.doesNotMatch(details, /PRIVATE_/);
      await review.close();
      const observed = () => readFileSync(join(home, "observed.log"), "utf8").split("\n");
      const writes = () => observed().filter((x) => x === "typeText").length;
      assert.equal(writes(), 1);
      // The new application is denied. A model attempting the previous handle
      // afterwards must not trigger another observation or action.
      const before = observed().filter((x) => x === "getState").length;
      actions.push(app("Other"), read("Notes"));
      await prompt("refuse");
      await button("拒绝").click();
      await done(1);
      const denied = await latest();
      assert.equal(denied.steps.flatMap((s) => s.tools)[0].approvals[0].outcome, "rejected");
      assert.equal(observed().filter((x) => x === "getState").length, before);
      assert.equal(writes(), 1);
      actions.push(app("Other"));
      await prompt("remember");
      await page.getByText("记住对此应用的选择", { exact: true }).click();
      await button("允许").click();
      await done(2);
      assert.equal((await latest()).steps.flatMap((s) => s.tools)[0].approvals[0].scope, "persistent");
      await card();
      await page.locator('[data-plugin-item="ui-cua"] button').first().click();
      await button("再次询问").click();
      await page.getByText("暂无已保存的应用权限。", { exact: true }).waitFor();
      await page.goto(new URL(url).origin);
      await page.getByText("新会话", { exact: true }).first().click();
      actions.push(app("Other"));
      await prompt("cancel");
      await button("允许").waitFor();
      const second = await page.context().newPage();
      await second.goto(new URL(url).origin);
      await second.getByRole("button", { name: "插件", exact: true }).click();
      const toggle = second.locator('[data-plugin-item="ui-cua"]').getByRole("switch");
      await toggle.click();
      await button("允许").waitFor({ state: "hidden" });
      await page.waitForFunction(
        async () => (await (await fetch("/api/cua/traces")).json()).items[0].status === "aborted",
      );
      await second.locator('[data-plugin-item="ui-cua"] [role="switch"][aria-checked="false"]').waitFor();
      await second.close();
      assert.equal(writes(), 1);
      await page.goto(new URL(url).origin);
      await prompt("disabled");
      await done(0);
      assert.ok(!requests.at(-1).some((f) => f.name === "cua"));
      assert.equal(requests.at(-1).length, 8);
      assert.equal(receivedImage, false);

      // Restart the same profile with native image input. Exercise DSH image
      // admission, model transport and trace metadata with a synthetic window.
      await page.close();
      await close();
      const models = JSON.parse(readFileSync(file, "utf8"));
      models[0].input = ["text", "image"];
      writeFileSync(file, JSON.stringify(models));
      await launch({ screenRecording: true });
      await (await card()).click();
      await page.locator('[data-plugin-item="ui-cua"] [role="switch"][aria-checked="true"]').waitFor();
      await page.goto(new URL(url).origin);
      await page.getByText("新会话", { exact: true }).first().click();
      // AXShowMenu may time out after dispatch. DSH must still be able to
      // inspect the same window and perform a new action in this turn.
      const element = { appHandle: "Browser", windowId: "w", snapshotId: "s", elementId: "1" };
      actions.push(
        app("Browser"),
        read("Browser"),
        { method: "performAction", params: { ...element, action: "AXShowMenu" } },
        { method: "getCapabilities", params: {} },
        { method: "screenshot", params: { appHandle: "Browser", windowId: "w" } },
        read("Browser"),
        { method: "click", params: element },
        read("Browser"),
      );
      await prompt("vision");
      await button("允许").click();
      await done(0);
      const visual = await latest();
      const recovery = visual.steps.flatMap((s) => s.tools);
      assert.deepEqual(
        recovery.map((t) => [t.method, t.outcome]),
        [
          ["getApp", "ok"],
          ["getState", "ok"],
          ["performAction", "failed"],
          ["getCapabilities", "ok"],
          ["screenshot", "ok"],
          ["getState", "ok"],
          ["click", "ok"],
          ["getState", "ok"],
        ],
      );
      assert.equal(observed().filter((method) => method === "performAction").length, 1);
      assert.ok(
        outputs.some((output) =>
          /NATIVE_ERROR: Accessibility perform AXShowMenu failed with error -25204/.test(output),
        ),
      );
      assert.match(outputs.at(-1), /PRIVATE_CODE/);
      assert.equal(recovery.at(-1).readback, true);
      assert.deepEqual(visual.steps[0].attempts[0].config.input, ["text", "image"]);
      assert.match(guidance, /getScreenshot\(/);
      assert.doesNotMatch(guidance, /This route supports text only/);
      assert.match(JSON.stringify(requests.at(-1).find((f) => f.name === "cua").parameters), /"screenshot"/);
      assert.ok(receivedImage);
      assert.doesNotMatch(JSON.stringify(visual), /iVBORw0KGgo|PRIVATE_/);
    } catch (e) {
      console.log(
        "test page",
        await page
          ?.locator("body")
          .innerText({ timeout: 500 })
          .then((t) => t.slice(-360))
          .catch(() => ""),
        outputs.slice(-2),
      );
      throw e;
    }
  },
);
