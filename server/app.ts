import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { ZodError } from "zod";
import { createRuntime, piExecutor } from "../agent/pi.js";
import type { Execute } from "../agent/runtime.js";
import { busy, choice, cursor, id, runRequest, type RunEvent } from "../shared/protocol.js";
import { ApiFailure, Conversations, type Run } from "./runs.js";
import type { Configuration } from "./config.js";

function stream(run: Run, after: number) {
  let index = after;
  let timer: NodeJS.Timeout | undefined;
  // Read directly from the append-only sequence, including during catch-up.
  const pump = () => {
    while (index < run.events.length) {
      const event: RunEvent = run.events[index++];
      if (!output.push(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)) return;
    }
    if (!busy(run.status)) output.push(null);
  };
  const wake = () => {
    if (output.readableLength < output.readableHighWaterMark) pump();
  };
  const output = new Readable({
    read: pump,
    destroy(error, done) {
      clearInterval(timer);
      run.listeners.delete(wake);
      done(error);
    },
  });
  run.listeners.add(wake);
  timer = setInterval(() => {
    if (output.readableLength === 0 && busy(run.status)) output.push(": keepalive\n\n");
  }, 15000);
  timer.unref();
  return output;
}

export async function createApp(
  config: Configuration,
  options: {
    execute?: Execute;
    webRoot?: string;
    dev?: boolean;
  } = {},
) {
  const execute =
    options.execute ??
    piExecutor(config.root, config.data, await createRuntime(config.data, config.models.values()));
  const store = new Conversations(config, execute);
  const app = Fastify({ logger: false, bodyLimit: 160 * 1024 });
  app.addHook("preClose", async () => store.close());
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ApiFailure) {
      return reply.code(err.status).send({ code: err.code, message: err.message });
    }
    if (
      err instanceof ZodError ||
      (err instanceof Error && "statusCode" in err && Number(err.statusCode) < 500)
    ) {
      return reply.code(400).send({ code: "bad_request", message: "请求格式错误，请检查输入。" });
    }
    return reply.code(500).send({ code: "internal", message: "本地服务无法处理请求，请检查数据目录。" });
  });
  app.addHook("onRequest", async (request, reply) => {
    const host = request.headers.host ?? "";
    const port = request.raw.socket.localPort;
    const allowed = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (options.dev) allowed.push("127.0.0.1:5173", "localhost:5173");
    const { origin, "sec-fetch-site": site } = request.headers;
    if (
      !allowed.includes(host) ||
      (origin && origin !== "http://" + host) ||
      (site && site !== "same-origin" && site !== "none") ||
      (request.method === "POST" && !request.headers["content-type"]?.startsWith("application/json"))
    ) {
      throw new ApiFailure(403, "forbidden", "仅接受本机同源请求。");
    }
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; img-src 'self' data:",
    );
    if (request.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
  });
  app.get("/api/models", async () => config.catalog);
  app.get("/api/sessions", async () => store.list());
  app.post("/api/sessions", async (_, reply) => reply.code(201).send(store.create()));
  app.get<{ Params: { sessionId: string } }>("/api/sessions/:sessionId", async (req) =>
    store.session(id.parse(req.params.sessionId)).details(),
  );
  app.post<{ Params: { sessionId: string } }>("/api/sessions/:sessionId/runs", async (req, reply) => {
    const runId = store.submit(id.parse(req.params.sessionId), runRequest.parse(req.body));
    return reply.code(202).send({ runId });
  });
  app.post<{ Params: { runId: string } }>("/api/runs/:runId/abort", async (req) =>
    store.run(id.parse(req.params.runId)).abort(),
  );
  app.route<{ Params: { runId: string; approvalId: string } }>({
    method: ["GET", "POST"],
    url: "/api/runs/:runId/approvals/:approvalId",
    async handler(req) {
      const run = store.run(id.parse(req.params.runId));
      const approvalId = id.parse(req.params.approvalId);
      const decision = req.method === "POST" ? choice.parse(req.body).decision : undefined;
      const result = run.approvals.access(approvalId, decision);
      if (result.status === 200) return result.preview ?? { decision: result.decision };
      if (result.status === 409) throw new ApiFailure(409, "decided", "另一页面已提交不同决定。");
      if (
        result.status === 410 ||
        run.events.some((e) => e.type === "approval.requested" && e.approvalId === approvalId)
      )
        throw new ApiFailure(410, "expired", "授权已失效，请重新发起操作。");
      throw new ApiFailure(404, "unknown_approval", "找不到该授权请求。");
    },
  });
  app.get<{ Params: { runId: string }; Querystring: { after?: string } }>(
    "/api/runs/:runId/events",
    async (req, reply) => {
      const run = store.run(id.parse(req.params.runId));
      const after = cursor.parse(req.headers["last-event-id"] ?? req.query.after ?? "0");
      if (after > run.events.length) throw new ApiFailure(400, "invalid_cursor", "事件位置无效。");
      if (after === run.events.length && !busy(run.status)) return reply.code(204).send();
      return reply
        .type("text/event-stream; charset=utf-8")
        .header("X-Accel-Buffering", "no")
        .send(stream(run, after));
    },
  );
  const root = options.webRoot ?? resolve("web/dist");
  if (!options.dev && existsSync(root)) await app.register(fastifyStatic, { root });
  return app;
}
