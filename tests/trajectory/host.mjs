export const inject = ["connection", "sessionQuery"];

export function summary(events) {
  const calls = new Map(),
    asks = new Map();
  let turn, model, end;
  for (const { type, data } of events) {
    if (type === "turn/start") {
      turn = data.turn;
      calls.clear();
      asks.clear();
      end = undefined;
    }
    if (type === "request/header") model = data.header.config.model;
    if (type === "tool/call") calls.set(data.callId, { tool: data.name });
    if (type === "approval/asked") asks.set(data.id, data.callId);
    if (type === "approval/decided") {
      const item = calls.get(asks.get(data.id));
      if (item) item.approval = data.outcome;
    }
    if (type === "tool/result") {
      const item = calls.get(data.message.toolCallId);
      if (item) item.result = data.message.isError ? "error" : "ok";
    }
    if (type === "turn/end") end = data.reason.kind;
  }
  return {
    commit: process.env.CUA_COMMIT ?? "unknown",
    turn,
    model: model ?? "unknown",
    tools: [...calls.values()],
    end: end ?? "unknown",
  };
}

export function apply(ctx) {
  let id;
  ctx.on("session/event", (session, event) => {
    if (event.type === "turn/end") id = session.id;
  });
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: "/api/cua/summary",
        methods: ["GET"],
        requestBody: "buffered",
        async fetch() {
          if (!id) return Response.json({ end: "unknown" });
          const { events } = await ctx.sessionQuery.readSession(id);
          return Response.json(summary(events), { headers: { "cache-control": "no-store" } });
        },
      }),
    "synthetic task only",
  );
}
