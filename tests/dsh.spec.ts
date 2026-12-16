import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, sentinel } from "./fixture.js";

test("FE-016 · DSH approval survives refresh, stays single-use across tabs, and persists after rollback", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  const f = await fixture({}, "dsh");
  const file = join(f.workspace, "new.md");
  const send = async (text: string) => {
    await page.getByLabel("输入消息").fill(text);
    await page.getByRole("button", { name: "发送", exact: true }).click();
  };
  const ready = async (count: number) => {
    await expect(page.locator(".meta")).toHaveCount(count);
    await expect(page.locator(".meta").last()).toContainText("已完成", { timeout: 18000 });
  };
  try {
    await page.goto(f.url);
    await expect(page.locator(".readonly")).toContainText("DSH");
    await send("native-file");
    const card = page.getByRole("region", { name: "待授权" });
    await expect(card).toContainText("preview-only", { timeout: 18000 });
    expect(existsSync(file)).toBe(false);
    const url = page.url();
    const second = await context.newPage();
    await second.goto(url);
    await expect(second.getByRole("button", { name: "拒绝" })).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(card).toContainText("preview-only");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    const path = await page.evaluate(async () => {
      const session = await (await fetch("/api/sessions/" + location.hash.slice(1))).json();
      return "/api/runs/" + session.activeRunId;
    });
    const reply = page.waitForResponse(
      (r) => r.url().includes("/approvals/") && r.request().method() === "POST",
    );
    await card.getByRole("button", { name: "仅允许这次修改" }).click();
    const answer = await reply;
    expect(answer.status()).toBe(200);
    expect((await second.request.post(answer.url(), { data: { decision: "reject" } })).status()).toBe(409);
    await ready(1);
    await expect(second.locator(".decision")).toContainText("已允许一次");
    await second.close();
    expect(readFileSync(file, "utf8")).toBe("preview-only\n");
    const record = await (await page.request.get(f.url + path + "/events")).text();
    expect(record).not.toContain(sentinel);
    expect(record).not.toContain("preview-only");
    expect(record.match(/"type":"tool.started"/g)).toHaveLength(1);
    expect(record.match(/"type":"run.finished"/g)).toHaveLength(1);
    await f.restart(true, "pi");
    await page.reload();
    await expect(page.locator(".decision")).toContainText("已允许一次");
    await expect(page.locator(".readonly")).toContainText("DSH");
    await send("slow");
    await expect(page.locator(".answer").last()).toHaveText("第一段", { timeout: 18000 });
    await ready(2);
    expect(f.requests.at(-1)?.tools.map((t) => t.function.name)).toContain("glob");
    await page.getByTitle("展开侧栏").click();
    await page.getByText("新建会话").click();
    await expect(page.locator(".readonly")).toContainText("Pi");
    await send("pi continuation");
    await ready(1);
    expect(f.requests.at(-1)?.tools.map((t) => t.function.name)).toEqual(["list_workspace", "read_text"]);
  } finally {
    await page.close();
    await f.close();
  }
});
