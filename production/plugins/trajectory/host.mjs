import { writer } from "../../../rsi/trajectory/queue.mjs";
import { states } from "../../../rsi/trajectory/schema.mjs";
import { inScope, observe, recoverFacts } from "./events.mjs";

export const name = "cua-rsi-trajectory";
export const inject = ["connection", "sessionQuery"];
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
}

export async function restore(store, sessionQuery) {
  const pending = await store.query("unfinished");
  for (const { sessionId, turn } of pending) {
    const owner = { sessionId, turn };
    try {
      const snapshot = await sessionQuery.readSession(sessionId);
      if (!inScope(snapshot.session) || snapshot.session.id !== sessionId) throw Error();
      const facts = recoverFacts(snapshot, turn);
      const batch = facts.map((fact) => ({ ...owner, fact }));
      const complete = facts.some((f) => f.kind === "end");
      batch.push({ ...owner, recovered: complete, gap: !complete });
      await store.query("write", batch);
    } catch {
      await store.query("write", [{ ...owner, gap: true }]);
    }
  }
}

// Exact connection routes are authenticated owner-only by DSH. Re-check
// membership in the current workspace for every page and detail read.
export async function respond(request, detail, sessionQuery, store) {
  const bad = () => json({ error: "invalid" }, 400);
  if (request.method !== "GET") return json({ error: "method" }, 405);
  const url = new URL(request.url);
  const params = url.searchParams;
  const fields = detail ? ["traceId"] : ["sessionId", "status", "cursor", "limit"];
  if ([...params.keys()].some((k) => !fields.includes(k) || params.getAll(k).length !== 1)) return bad();
  const { traceId, sessionId, status, cursor, limit = "25" } = Object.fromEntries(params);
  if (detail && !uuid.test(traceId)) return bad();
  if (sessionId !== undefined && !/^[\w-]{1,128}$/.test(sessionId)) return bad();
  if (status !== undefined && status !== "abnormal" && !states.includes(status)) return bad();
  if (!/^[1-9]\d?$/.test(limit) || Number(limit) > 50) return bad();
  let after;
  if (cursor !== undefined) {
    const parts = cursor.split(",");
    if (parts.length !== 2 || !/^\d{1,15}$/.test(parts[0]) || !uuid.test(parts[1])) return bad();
    after = [Number(parts[0]), parts[1]];
  }
  try {
    const sessions = await sessionQuery.listSessions();
    const allowed = sessions.filter((s) => inScope(s.header)).map((s) => s.header.id);
    if (detail) {
      const trace = await store.query("readTrace", traceId, allowed);
      return trace ? json(trace) : json({ error: "missing" }, 404);
    }
    if (sessionId && !allowed.includes(sessionId)) return json({ error: "missing" }, 404);
    const result = await store.query("listTraces", {
      sessionId,
      status,
      cursor: after,
      limit: Number(limit),
      allowed,
    });
    return json(result);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

export function apply(ctx, config) {
  let store;
  try {
    const options = structuredClone(config);
    store = writer(process.env.DSH_HOME);
    ctx.effect(() => () => store.close(), "trajectory: close database");
    restore(store, ctx.sessionQuery).catch(store.fail);
    observe(ctx, options, store.enqueue, store.fail);
  } catch {
    store?.fail();
  }
  for (const [path, detail] of [
    ["/api/cua/traces", false],
    ["/api/cua/trace", true],
  ]) {
    ctx.effect(
      () =>
        ctx.connection.fetch.register({
          path,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => respond(request, detail, ctx.sessionQuery, store),
        }),
      "trajectory: " + path,
    );
  }
}
