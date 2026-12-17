import { fingerprint, attemptUsage, states } from "../../../rsi/trajectory/schema.mjs";
import { methodName } from "../computer-use.mjs";
import { toolNames } from "../../configs/web.mjs";

export const inScope = (header) =>
  header?.cwd === process.cwd() && header.agentPreset === "standard" && !header.origin;
const tools = new Set([...toolNames, "cua"]);
function methodOf(args) {
  try {
    return methodName((typeof args === "string" ? JSON.parse(args) : args)?.method);
  } catch {
    return "unknown";
  }
}
const approvals = new Set(["allowed-once", "rejected", "unavailable", "cancelled"]);
const ref = (id) => (id == null ? null : fingerprint(id).slice(0, 24));
const errors = new Set([
  "APPROVAL_REJECTED",
  "APPROVAL_CANCELLED",
  "APPROVAL_UNAVAILABLE",
  "TOOL_NOT_STARTED",
  "TOOL_OUTCOME_UNKNOWN",
  "TOOL_DENIED",
  "TOOL_EXECUTION_FAILED",
  "INVALID_TOOL_ARGUMENTS",
  "TIMEOUT",
  "RATE_LIMIT",
  "AUTH",
  "SERVER",
  "TRANSPORT",
  "INVALID_REQUEST",
  "CONTEXT_WINDOW_EXCEEDED",
]);
const errorCode = (code) => (errors.has(code) ? code : "OTHER");
function resultOf(d) {
  const code = d.error?.code;
  if (code === "TOOL_OUTCOME_UNKNOWN") return "unknown";
  if (code === "TOOL_NOT_STARTED") return "not-started";
  if (code === "APPROVAL_REJECTED") return "rejected";
  if (code === "APPROVAL_CANCELLED") return "cancelled";
  return d.message.isError ? "failed" : "ok";
}

// Never enqueue native objects, argument strings, message text, streams or error prose.
export function projector(models = [], initialHeader, initialPrompt = null) {
  let route,
    toolsVersion,
    prompt = initialPrompt;
  function header(h) {
    if (!h) return;
    route = h.config;
    toolsVersion = h.tools ? fingerprint(h.tools) : null;
  }
  header(initialHeader);
  function config(source) {
    const selected = source?.model ? source : route;
    const found = models.find((m) => m.provider === selected?.provider && m.modelId === selected?.model);
    const { provider, ...safe } = found ?? { modelId: null, weights: null };
    const fields = { ...safe, prompt, tools: toolsVersion ?? null };
    return { ...fields, configId: fingerprint(fields) };
  }
  function event({ seq, time, type, data: d, surfaceOp }, currentPrompt) {
    const base = { key: String(seq), seq, time };
    switch (type) {
      case "turn/start":
        return { ...base, kind: "start" };
      case "turn/end":
        return {
          ...base,
          kind: "end",
          reason: states.includes(d.reason.kind) ? d.reason.kind : "unknown",
          userStopped: d.reason.reason?.kind === "user",
          errorCode: d.reason.kind === "error" ? errorCode(d.reason.error?.code) : null,
        };
      case "step/start":
        return { ...base, kind: "step", step: d.step };
      case "step/end":
        return { ...base, kind: "stepEnd", step: d.step };
      case "user/message":
        return { ...base, kind: "input" };
      case "system/message":
        prompt =
          typeof currentPrompt === "string"
            ? currentPrompt
            : fingerprint([d.message.source?.reset ? null : prompt, d.message.content]);
        break;
      case "request/header":
        header(d.header);
        break;
      case "request/context":
        route = d;
        break;
      case "assistant/message":
      case "assistant/attempt": {
        const usage = d.stream?.findLast((r) => r.type === "chunk" && r.chunk.type === "usage")?.chunk.usage;
        const finish = d.stream?.findLast((r) => r.type === "chunk" && r.chunk.type === "finish")?.chunk
          .reason;
        return {
          ...base,
          kind: "model",
          step: d.step,
          config: config(d.message?.source),
          status:
            d.interrupted || finish?.kind === "aborted"
              ? "interrupted"
              : type === "assistant/attempt"
                ? "failed"
                : "returned",
          errorCode: finish?.failure ? errorCode(finish.failure.code) : null,
          usage: attemptUsage(d.usage, usage),
        };
      }
      case "tool/call":
        return {
          ...base,
          kind: "call",
          step: d.step,
          name: tools.has(d.name) ? d.name : "unknown",
          ...(d.name === "cua" && { method: methodOf(d.arguments) }),
          callId: ref(d.callId),
        };
      case "approval/asked":
        return { ...base, kind: "ask", id: ref(d.id), callId: ref(d.callId) };
      case "approval/decided":
        return {
          ...base,
          kind: "decision",
          id: ref(d.id),
          outcome: approvals.has(d.outcome) ? d.outcome : "unknown",
        };
      case "tool/result": {
        if (surfaceOp && surfaceOp !== "append") break;
        const outcome = resultOf(d);
        return {
          ...base,
          kind: "result",
          step: d.step,
          callId: ref(d.message.toolCallId),
          outcome,
          errorCode: d.error ? errorCode(d.error.code) : null,
          synthetic: outcome === "unknown" || outcome === "not-started",
        };
      }
    }
  }
  return { event, config };
}

export function observe(ctx, { version, models }, enqueue, failed) {
  const sessions = new WeakMap();
  const active = new WeakMap();
  const systemPrompt = (session) => {
    const messages = session
      .deriveMessages()
      .filter((m) => m.role === "system")
      .map((m) => m.content);
    return messages.length ? fingerprint(messages) : null;
  };
  const emit = (s, fact) => {
    if (fact) enqueue({ ...s.owner, fact });
  };
  ctx.on(
    "cua-agent/observation",
    (session, id, data) => {
      try {
        const s = sessions.get(session);
        if (!s?.owner || !id) return;
        const callId = ref(id);
        const kind = data.phase;
        if (!["submit", "ask", "decision", "dispatch", "readback"].includes(kind)) return;
        const base = { seq: s.last, time: Date.now(), kind, callId };
        if (kind === "readback" || kind === "dispatch") {
          emit(s, {
            ...base,
            key: "cua-" + kind + "-" + callId,
            ...(kind === "dispatch" && { sent: data.sent === true }),
          });
          return;
        }
        if (kind === "submit") {
          emit(s, {
            ...base,
            key: "cua-submit-" + callId + "-" + s.operation++,
            method: methodName(data.method),
            application:
              Number.isSafeInteger(data.application) && data.application > 0 ? data.application : null,
            systemInput: data.systemInput === true,
          });
          return;
        }
        const category = data.category;
        if (!["application", "system-input"].includes(category)) return;
        const request = ref([callId, category]);
        emit(s, {
          ...base,
          key: "cua-" + kind + "-" + request,
          id: request,
          category,
          ...(kind === "decision" && {
            outcome: approvals.has(data.outcome) ? data.outcome : "unknown",
            scope: data.scope === "persistent" ? "persistent" : "session",
          }),
        });
      } catch {
        failed();
      }
    },
    { global: true },
  );
  ctx.on(
    "session/event",
    (session, e) => {
      try {
        if (!inScope(session.header)) return;
        let s = sessions.get(session);
        if (e.type === "turn/start") {
          if (!s) {
            s = { project: projector(models, session.requestHeader(), systemPrompt(session)) };
            sessions.set(session, s);
          }
          s.owner = { sessionId: session.id, turn: e.data.turn };
          s.last = e.seq - 1;
          s.operation = 0;
        }
        if (!s?.owner || e.seq <= s.last) return;
        if (e.seq > s.last + 1) emit(s, { key: "gap-" + e.seq, kind: "gap", seq: e.seq });
        s.last = e.seq;
        const fact = s.project.event(e, e.type === "system/message" ? systemPrompt(session) : undefined);
        if (fact?.kind === "start") enqueue({ ...s.owner, version, fact });
        else emit(s, fact);
        if (e.type === "turn/end") s.owner = null;
      } catch {
        failed();
      }
    },
    { global: true },
  );
  ctx.on(
    "agent/assistant-stream",
    ({ agent, frame }) => {
      if (frame.type === "chunk") return;
      try {
        const session = agent.session,
          s = sessions.get(session);
        if (!s?.owner) return;
        if (frame.type === "start") {
          const pending = {
            key: "timing-" + session.seq,
            kind: "timing",
            seq: session.seq,
            time: Date.now(),
            step: frame.step,
            config: s.project.config(),
          };
          active.set(agent, { pending, id: frame.attemptId });
          emit(s, pending);
        } else if (frame.type === "end") {
          const current = active.get(agent);
          if (current?.id !== frame.attemptId) return;
          active.delete(agent);
          emit(s, {
            ...current.pending,
            end: Date.now(),
            settledSeq: frame.outcome.seq ?? null,
            abandoned: frame.outcome.kind === "abandoned",
          });
        }
      } catch {
        failed();
      }
    },
    { global: true },
  );
}

// Only touch an already registered turn. No replay is submitted to the Agent.
export function recoverFacts(snapshot, turn) {
  // Never substitute today's model configuration for a prior launch.
  const project = projector();
  const facts = [];
  let inside = false;
  for (const e of snapshot.events.slice(snapshot.inheritedEventCount ?? 0)) {
    if (e.type === "turn/start") {
      if (inside) break;
      inside = e.data.turn === turn;
    }
    if (!inside && !["request/header", "request/context", "system/message"].includes(e.type)) continue;
    const fact = project.event(e);
    if (inside && fact) facts.push(fact);
    if (inside && e.type === "turn/end") break;
  }
  return facts;
}
