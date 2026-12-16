import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { configuration } from "../server/config.js";
import { createApp } from "../server/app.js";

interface ProviderRequest {
  model: string;
  thinking?: { type: string };
  reasoning_effort?: string;
  messages: { role: string; content: unknown }[];
  tools: { function: { name: string } }[];
}
export const sentinel = "fixture-key-no-real-credentials";
export const sample = "npm run azure-934";
const paths = ["README.md", "missing.txt", "../outside.txt", "link.txt"];

async function respond(body: ProviderRequest, res: ServerResponse) {
  const latest = body.messages.findLastIndex(
    (m) => m.role === "user" && !JSON.stringify(m.content).includes("<system-reminder>"),
  );
  const text = JSON.stringify(body.messages[latest]?.content);
  const results = body.messages.slice(latest).filter((m) => m.role === "tool");
  if (text.includes("deny-provider")) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: sentinel } }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  function send(delta: object, finish_reason: string | null = null) {
    if (!res.destroyed)
      res.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
  }
  send({ role: "assistant" });
  if (
    text.includes("native-file") &&
    body.tools.some((t) => t.function.name === "write") &&
    !results.length
  ) {
    send({
      tool_calls: [
        {
          index: 0,
          id: "native-write",
          type: "function",
          function: {
            name: "write",
            arguments: JSON.stringify({ file_path: "new.md", content: "preview-only\n" }),
          },
        },
      ],
    });
    send({}, "tool_calls");
    res.end("data: [DONE]\n\n");
    return;
  }
  if (text.includes("slow") || text.includes("broken")) {
    send({ content: "第一段" });
    await delay(text.includes("broken") ? 80 : 1400);
    if (text.includes("broken")) {
      res.destroy();
      return;
    }
    send({ content: "第二段" });
  } else if (text.includes("tools") && results.length < paths.length) {
    if (!results.length) send({ content: "正在核对文件。" });
    const args = JSON.stringify({ path: paths[results.length] });
    send({
      tool_calls: [
        {
          index: 0,
          type: "function",
          id: "call_" + results.length,
          function: { name: "read_text", arguments: args },
        },
      ],
    });
    send({}, "tool_calls");
    res.end("data: [DONE]\n\n");
    return;
  } else {
    const answer = results.length
      ? JSON.stringify(results).includes(sample)
        ? sample
        : "读取失败"
      : "回答 " + body.model;
    send({ content: answer });
  }
  send({}, "stop");
  res.end("data: [DONE]\n\n");
}

export async function fixture(options: { deepseekThinking?: boolean } = {}, initial: "pi" | "dsh" = "pi") {
  const dir = mkdtempSync(join(tmpdir(), "CuaAgentRSI-"));
  const workspace = join(dir, "project");
  const data = join(dir, "data");
  const file = join(dir, "models.json");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "README.md"), sample);
  writeFileSync(join(dir, "outside.txt"), "OUTSIDE_PRIVATE_CONTENT");
  symlinkSync("../outside.txt", join(workspace, "link.txt"));
  const requests: ProviderRequest[] = [];
  const provider = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions" || req.headers.authorization !== "Bearer " + sentinel) {
      res.writeHead(401);
      res.end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body: ProviderRequest = JSON.parse(raw);
    requests.push(body);
    await respond(body, res);
  }).listen(0, "127.0.0.1");
  await once(provider, "listening");
  const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
  process.env.TINY_TEST_CREDENTIAL = sentinel;
  writeFileSync(
    file,
    JSON.stringify(
      ["Alpha", "Beta"].map((name) => ({
        id: name.toLowerCase(),
        name,
        model: name + "-model",
        baseUrl,
        apiKeyEnv: "TINY_TEST_CREDENTIAL",
        ...options,
      })),
    ),
  );
  const config = configuration(workspace, data, file, undefined, initial);
  let app = await createApp(config);
  let url = await app.listen({ host: "127.0.0.1", port: 0 });
  return {
    config,
    dir,
    file,
    data,
    requests,
    workspace,
    url,
    disconnect() {
      app.server.closeAllConnections();
    },
    async restart(configured = true, runtime: "pi" | "dsh" = initial) {
      const port = +new URL(url).port;
      await app.close();
      app = await createApp(
        configuration(workspace, data, configured ? file : undefined, undefined, runtime),
      );
      url = await app.listen({ host: "127.0.0.1", port });
    },
    async close() {
      await app.close();
      provider.closeAllConnections();
      provider.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
