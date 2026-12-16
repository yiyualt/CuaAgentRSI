import { expect, test as base, type Page } from "@playwright/test";
import { fixture, sample, sentinel } from "./fixture.js";

const test = base.extend<{ app: Awaited<ReturnType<typeof fixture>> }>({
  app: async ({ page }, use) => {
    const server = await fixture();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" && !m.text().includes("ERR_INCOMPLETE_CHUNKED_ENCODING"))
        errors.push(m.text());
    });
    try {
      await use(server);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
      await server.close();
    }
  },
});

async function send(page: Page, text: string) {
  await page.getByLabel("输入消息").fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

test("AC1, AC2, AC7 · configure, switch model, switch sessions and restore", async ({ page, app }) => {
  await app.restart(false);
  await page.goto(app.url);
  await expect(page.getByText("查看配置")).toBeVisible();
  await page.getByText("阅读 README").click();
  await expect(page.getByLabel("输入消息")).toHaveValue(/README/);
  await expect(page.getByTitle("发送")).toBeDisabled();
  await page.getByText("查看配置").click();
  await expect(page.getByRole("dialog")).toContainText("CUA_AGENT_RSI_MODELS");
  await app.restart();
  await page.getByText("重新加载配置").click();
  await send(page, "first marker");
  await expect(page.locator(".answer")).toHaveText("回答 Alpha-model");
  await page.locator(".picker").click();
  await page.getByRole("button", { name: "Beta" }).click();
  await send(page, "another question");
  await expect(page.locator(".answer").last()).toHaveText("回答 Beta-model");
  expect(JSON.stringify(app.requests.at(-1))).toContain("first marker");
  await page.getByText("新建会话").click();
  await send(page, "private separate room");
  await expect(page.locator(".meta")).toContainText("已完成");
  expect(JSON.stringify(app.requests.at(-1))).not.toContain("first marker");
  await app.restart();
  await page.reload();
  await page.getByLabel("搜索会话").fill("first");
  await page.locator("nav button").first().click();
  await expect(page.locator(".answer")).toHaveCount(2);
  await expect(page.locator(".picker")).toHaveText("Beta");
  expect(app.requests).toHaveLength(3);
});

test("AC3, AC4, AC9, AC10 · ordered real Pi tools and trace on mobile", async ({ page, app }) => {
  const wire: string[] = [];
  page.on("request", (r) => wire.push(r.url(), r.postData() || "", JSON.stringify(r.headers())));
  page.on("response", async (r) => {
    if (r.url().includes("/api/")) wire.push(await r.text().catch(() => ""));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(app.url);
  await send(page, "tools");
  await expect(page.locator(".meta")).toContainText("已完成");
  await expect(page.locator(".tool")).toHaveCount(4);
  await expect(page.locator(".response > .answer")).toHaveText(["正在核对文件。", sample]);
  await page.locator(".tool summary").first().click();
  await expect(page.locator(".tool pre").first()).toContainText(sample);
  await page.locator(".tool summary").last().click();
  await expect(page.locator(".tool").last()).toContainText("调用失败");
  await page.getByText("执行记录", { exact: true }).click();
  await expect(page.locator(".trace")).toContainText("1.6.0");
  await expect(page.locator(".trace")).toContainText("read_text");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByTitle("展开侧栏").click();
  await expect(page.locator("nav")).toContainText("tools");
  expect(wire.join("")).not.toContain(sentinel);
  expect(await page.locator("body").textContent()).not.toContain("OUTSIDE_PRIVATE_CONTENT");
});

test("AC5, AC6 · stop while streaming, continue and recover from provider failure", async ({ page, app }) => {
  await page.goto(app.url);
  await send(page, "slow");
  await expect(page.locator(".answer")).toHaveText("第一段");
  await page.getByTitle("停止").click();
  await expect(page.locator(".meta")).toContainText("已停止");
  await send(page, "broken");
  await expect(page.getByRole("alert")).toContainText("未能完成回答");
  await expect(page.locator(".answer").last()).toHaveText("第一段");
  await send(page, "continue");
  await expect(page.locator(".answer").last()).toHaveText("回答 Alpha-model");
  expect(app.requests).toHaveLength(3);
});

test("AC8 · reload while streaming does not resubmit or duplicate text", async ({ page, app }) => {
  await page.goto(app.url);
  await send(page, "slow");
  await expect(page.locator(".answer")).toHaveText("第一段");
  await page.reload();
  await expect(page.locator(".answer")).toHaveText("第一段第二段");
  await expect(page.locator(".meta")).toContainText("已完成");
  expect(app.requests).toHaveLength(1);
});

test("AC8 · resume SSE from the last received event after losing the connection", async ({ page, app }) => {
  await page.goto(app.url);
  await send(page, "slow");
  await expect(page.locator(".answer")).toHaveText("第一段");
  app.disconnect();
  await expect(page.getByText("连接中断，正在重连…")).toBeVisible();
  await expect(page.locator(".answer")).toHaveText("第一段第二段");
  await expect(page.locator(".meta")).toContainText("已完成");
  expect(app.requests).toHaveLength(1);
});
