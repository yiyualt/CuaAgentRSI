import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { check } from "./workspace.mjs";
import { toolNames } from "../configs/web.mjs";

// Only the launcher sees upstream credentials. DSH owns model selection,
// history, tool execution and browser transport. This adapter speaks SSE only.
export async function providers(entries, home, signal) {
  const providers = {},
    env = {},
    routes = new Map();
  let active = false;
  const server = createServer(async (req, res) => {
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      const route = routes.get(req.headers.authorization);
      check(active && req.method === "POST" && !req.headers.origin && route && req.url === route.path);
      const { model, token } = route;
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        check((size += chunk.length) < 16 * 1024 * 1024);
        chunks.push(chunk);
      }
      const { model: id, messages, tools, stream } = JSON.parse(Buffer.concat(chunks).toString());
      check(
        id === model.model &&
          stream &&
          tools
            .map((t) => t.function.name)
            .sort()
            .join(",") === toolNames.join(","),
      );
      for (const { function: fn } of tools) {
        for (const key of [
          "sandbox_permissions",
          "justification",
          "run_in_background",
          "workdir",
          "offset",
          "limit",
        ])
          delete fn.parameters.properties[key];
        if (fn.name === "bash")
          fn.description =
            "Run a foreground command under the current DSH permission mode. Use npm test, npm run test, node --test, node --version or pwd. Include a description.";
        if (fn.name === "read") fn.description = "Read UTF-8 text using only a relative file_path.";
        if (fn.name === "web_fetch")
          fn.description =
            "Fetch a public HTTPS URL, following up to five public HTTPS redirects. No credentials or local addresses.";
      }
      const body = { model: id, stream, messages, tools, max_tokens: model.maxTokens };
      if (model.includeUsage) body.stream_options = { include_usage: true };
      if (model.deepseekThinking !== undefined) {
        body.thinking = { type: model.deepseekThinking ? "enabled" : "disabled" };
        if (model.deepseekThinking) body.reasoning_effort = "high";
      }
      // DeepSeek sometimes requires private reasoning on a follow-up tool
      // turn. Bind it to the exact tool call and keep it out of DSH history.
      for (const message of messages) {
        const first = message.tool_calls?.[0];
        if (first && model.deepseekThinking) message.reasoning_content = route.thinking.get(first.id) ?? "";
      }
      const response = await fetch(model.baseUrl.replace(/\/+$/, "") + "/chat/completions", {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          ...(model.key && { authorization: "Bearer " + model.key }),
        },
        body: JSON.stringify(body)
          .replaceAll(home + "/deepseek-harness/default-workspace/", "")
          .replaceAll(home + "/deepseek-harness/default-workspace", ".")
          .replaceAll(home, "[private]"),
        signal: AbortSignal.any([
          abort.signal,
          signal,
          AbortSignal.timeout((model.timeoutSec ?? 120) * 1000),
        ]),
      });
      check(response.ok && response.body);
      res.writeHead(200, { "content-type": "text/event-stream" });
      let buffer = "",
        thinking = "",
        firstId,
        ended = false;
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        check(buffer.length < 8 * 1024 * 1024);
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).trimEnd();
          buffer = buffer.slice(end + 1);
          if (!line.startsWith("data:")) continue;
          if (line.slice(5).trim() === "[DONE]") {
            ended = true;
            continue;
          }
          const frame = JSON.parse(line.slice(5));
          check(!frame.error && (!model.key || !line.includes(model.key)) && !line.includes(token));
          for (const choice of frame.choices ?? []) {
            if (choice.finish_reason)
              check(["stop", "tool_calls", "function_call"].includes(choice.finish_reason));
            const d = choice.delta;
            if (!d) continue;
            firstId ??= d.tool_calls?.[0]?.id;
            thinking += d.reasoning_content ?? "";
            check(thinking.length < 1024 * 1024);
            for (const field of ["reasoning", "reasoning_content", "reasoning_details", "thinking"])
              delete d[field];
          }
          res.write("data: " + JSON.stringify(frame) + "\n\n");
        }
      }
      check(ended && !buffer.trim());
      if (firstId && thinking && model.deepseekThinking) {
        route.thinking.set(firstId, thinking);
        if (route.thinking.size > 64) route.thinking.delete(route.thinking.keys().next().value);
      }
      res.end("data: [DONE]\n\n");
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(400).end("Model request failed. Check endpoint, configuration and credentials.");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  for (const [i, model] of entries.entries()) {
    const provider = "cua-" + Buffer.from(model.id).toString("hex");
    const token = randomUUID(),
      key = "CUA_MODEL_" + i;
    env[key] = token;
    routes.set("Bearer " + token, {
      model,
      token,
      path: "/" + provider + "/chat/completions",
      thinking: new Map(),
    });
    providers[provider] = {
      api: "openai-completions",
      baseURL: "http://127.0.0.1:" + server.address().port + "/" + provider,
      displayName: model.name,
      apiKeyEnv: key,
      compat: { maxTokensField: "max_tokens", supportsStore: false, supportsDeveloperRole: false },
      models: [
        {
          id: model.model,
          name: model.name,
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          reasoning: false,
        },
      ],
    };
  }
  return {
    providers,
    env,
    enable() {
      active = true;
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
