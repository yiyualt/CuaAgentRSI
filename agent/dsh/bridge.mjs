import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { check } from "./workspace.mjs";

export const names = ["bash", "edit", "glob", "grep", "read", "write"];
export function exact(tools) {
  check(Array.isArray(tools) && tools.slice().sort().join(",") === names.join(","));
}

export async function bridge({ model, signal, control, home, observe }) {
  const token = randomUUID(),
    controlKey = randomUUID();
  const key = model.apiKeyEnv ? process.env[model.apiKeyEnv] : undefined;
  check(!model.apiKeyEnv || key);
  let ready = false,
    failed = false,
    steps = 0;
  const server = createServer(async (req, res) => {
    try {
      signal.throwIfAborted();
      check(req.method === "POST" && !req.headers.origin);
      const internal = req.url === "/events";
      check(req.headers.authorization === "Bearer " + (internal ? controlKey : token));
      const chunks = [];
      let len = 0;
      for await (const part of req) {
        check((len += part.length) < 16 * 1024 * 1024);
        chunks.push(part);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (internal) {
        if (body.kind === "ready") {
          exact(body.tools);
          ready = true;
        }
        const result = await control(body);
        return res.end(JSON.stringify(result ?? {}));
      }
      check(
        !failed &&
          ready &&
          req.url === "/v1/chat/completions" &&
          body.model === model.model &&
          body.stream === true &&
          ++steps <= 32,
      );
      ready = false;
      exact(body.tools.map((t) => t.function.name));
      // Offer only the parameters supported by this workspace policy. Keep DSH's
      // native names, required fields, argument validation and execution.
      for (const { function: fn } of body.tools) {
        const fields = fn.parameters.properties;
        for (const excluded of [
          "sandbox_permissions",
          "justification",
          "run_in_background",
          "workdir",
          "offset",
          "limit",
        ])
          delete fields[excluded];
        if (fn.name === "bash")
          fn.description =
            "Run an approved foreground test in a read-only copy. Use npm test, npm run test, node --test, node --version or pwd. Include a brief description.";
        if (fn.name === "read")
          fn.description = "Read a complete UTF-8 text file using only the relative file_path.";
      }
      // Keep only the provider fields needed for one chat completion.
      const upstream = {
        model: model.model,
        stream: true,
        messages: body.messages,
        tools: body.tools,
        max_tokens: model.maxTokens,
      };
      if (model.deepseekThinking !== undefined) {
        upstream.thinking = { type: model.deepseekThinking ? "enabled" : "disabled" };
        if (model.deepseekThinking) upstream.reasoning_effort = "high";
      }
      const response = await fetch(model.baseUrl.replace(/\/+$/, "") + "/chat/completions", {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
        body: JSON.stringify(upstream)
          .replaceAll(home + "/project/", "")
          .replaceAll(home + "/project", ".")
          .replaceAll(home, "[private]"),
        signal: AbortSignal.any([signal, AbortSignal.timeout((model.timeoutSec ?? 120) * 1000)]),
      });
      check(response.ok && response.body);
      res.writeHead(200, { "content-type": "text/event-stream" });
      let buffer = "",
        ended = false,
        recorded = false;
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        check(buffer.length < 8 * 1024 * 1024);
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).trimEnd();
          buffer = buffer.slice(index + 1);
          if (line.startsWith("data:") && line.slice(5).trim() === "[DONE]") ended = true;
          if (line.startsWith("data:") && line.slice(5).trim() !== "[DONE]") {
            const frame = JSON.parse(line.slice(5));
            for (const choice of frame.choices ?? []) {
              if (choice.finish_reason)
                check(["stop", "tool_calls", "function_call"].includes(choice.finish_reason));
            }
            check(
              !frame.error &&
                (!key || !line.includes(key)) &&
                !line.includes(token) &&
                !line.includes(controlKey),
            );
            if (!recorded && typeof frame.model === "string") {
              recorded = true;
              observe?.({ requested: model.model, returned: frame.model.slice(0, 200) });
            }
          }
          res.write(line + "\n");
        }
      }
      check(!buffer.trim() && ended);
      res.end();
    } catch {
      if (
        req.headers.authorization === "Bearer " + token ||
        req.headers.authorization === "Bearer " + controlKey
      )
        failed = true;
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  return {
    url: base + "/v1",
    env: { CUA_CONTROL: base + "/events", CUA_TOKEN: controlKey, CUA_MODEL: token },
    success: () => steps > 0 && !failed,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
