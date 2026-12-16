import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { mkdtempSync, realpathSync, rmSync, mkdirSync, readFileSync, statSync, globSync } from "node:fs";
import { root, source } from "../scripts/source.mjs";
import { chromium } from "playwright";

test("无模型启动、实例互斥、异常退出、缓存重用和端口冲突", { timeout: 160000 }, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "01DshLifecycle-")));
  const workspace = join(base, "workspace");
  mkdirSync(workspace);
  const children = new Set();
  const occupied = createServer();
  t.after(async () => {
    occupied.close();
    for (const child of children) child.kill();
    rmSync(base, { recursive: true, force: true });
  });
  function start(port = "0") {
    const child = spawn(process.execPath, ["scripts/start.mjs"], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: base,
        WORKSPACE: workspace,
        CUA_AGENT_RSI_DATA: join(base, "data"),
        CUA_AGENT_RSI_NO_OPEN: "1",
        CUA_AGENT_RSI_MODELS: "",
        CUA_AGENT_RSI_PORT: port,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.add(child);
    const ready = Promise.withResolvers();
    let text = "";
    for (const output of [child.stdout, child.stderr])
      output.on("data", (chunk) => {
        text += chunk;
        if (text.includes("本机登录链接保存在")) ready.resolve(true);
      });
    const exit = once(child, "close").then(([code]) => {
      children.delete(child);
      ready.resolve(false);
      return code;
    });
    return { child, ready: ready.promise, exit, log: () => text };
  }
  const asset = join(source, "apps/web/dist/index.html");
  const before = statSync(asset).mtimeMs;
  const service = start();
  assert.ok(await service.ready, service.log());
  assert.doesNotMatch(service.log(), /token=|安装锁定依赖|下载 DSH|构建 DSH/);
  const [file] = globSync(join(base, "data/dsh-web/*/login.url"));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const login = new URL(readFileSync(file, "utf8").trim());
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ locale: "en-US" });
    await page.goto(login.href);
    await page.getByText("Select model", { exact: true }).last().waitFor({ timeout: 15000 });
  } finally {
    await browser.close();
  }
  const duplicate = start();
  assert.equal(await duplicate.exit, 1);
  assert.match(duplicate.log(), /已有实例/);
  service.child.kill("SIGKILL");
  await service.exit;
  for (let i = 0; i < 40; i++) {
    const response = await fetch(login.origin, { signal: AbortSignal.timeout(200) }).catch(() => null);
    if (!response) break;
    await delay(100);
  }
  await assert.rejects(fetch(login.origin));
  const restart = start(login.port);
  assert.ok(await restart.ready, restart.log());
  restart.child.kill("SIGTERM");
  assert.equal(await restart.exit, 0);
  assert.equal(statSync(asset).mtimeMs, before);
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  const conflict = start(String(occupied.address().port));
  assert.equal(await conflict.exit, 1);
  assert.match(conflict.log(), /端口已占用/);
  assert.ok(occupied.listening);
});
