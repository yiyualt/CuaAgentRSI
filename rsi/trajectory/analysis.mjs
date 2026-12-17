import { count, fingerprint, schemaVersion, totalUsage } from "./schema.mjs";

function elapsed(start, end) {
  return count(start) && count(end) && end >= start ? end - start : null;
}
function waiting(approvals) {
  let ms = 0,
    until = 0;
  for (const a of [...approvals].sort((a, b) => a.start - b.start)) {
    if (!count(a.durationMs)) return null;
    ms += Math.max(0, a.end - Math.max(until, a.start));
    until = Math.max(until, a.end);
  }
  return ms;
}
function leaders(steps, value) {
  let best = -1,
    eligible = 0,
    ids = [];
  for (const s of steps) {
    const n = value(s);
    if (!count(n)) continue;
    eligible++;
    if (n > best) {
      best = n;
      ids = [];
    }
    if (n === best) ids.push(s.step);
  }
  return { steps: ids, value: best < 0 ? null : best, eligible };
}

// Only sanitized facts enter this projection. Their keys survive delivery retries.
export function analyze({ traceId, sessionId, turn, version, facts, gap = false }) {
  const ordered = [...new Map(facts.map((f) => [f.key, f])).values()].sort((a, b) => a.seq - b.seq);
  const start = ordered.find((f) => f.kind === "start");
  const end = ordered.find((f) => f.kind === "end");
  const status = end?.reason ?? (gap ? "interrupted" : "running");
  const interrupted = status === "interrupted";
  const steps = new Map(),
    asks = new Map(),
    calls = new Map(),
    timings = new Map();
  const unlinked = [],
    messages = [];
  let incomplete = gap || interrupted || !start || (!!end && elapsed(start?.time, end.time) === null);
  for (const f of ordered) {
    if (f.kind === "timing") timings.set(f.settledSeq, f);
  }
  for (const f of ordered) {
    if (f.kind === "gap") incomplete = true;
    if (f.kind === "input") messages.push(f.seq);
    if (f.kind === "step")
      steps.set(f.step, { step: f.step, startSeq: f.seq, startedAt: f.time, attempts: [], tools: [] });
    const step = steps.get(f.step);
    if (["submit", "readback", "dispatch"].includes(f.kind)) {
      const tool = calls.get(f.callId);
      if (tool?.name !== "cua") incomplete = true;
      else if (f.kind === "readback") tool.readback = true;
      else if (f.kind === "dispatch") tool.dispatched = f.sent;
      else tool.operations.push({ method: f.method, application: f.application, systemInput: f.systemInput });
      continue;
    }
    if (f.kind === "ask") {
      const tool = f.callId ? calls.get(f.callId) : null;
      const item = { seq: f.seq, start: f.time, end: null, outcome: "pending", durationMs: null };
      if (f.category) item.category = f.category;
      asks.set(f.id, item);
      if (tool) tool.approvals.push(item);
      else {
        unlinked.push(item);
        incomplete = true;
      }
      continue;
    }
    if (f.kind === "decision") {
      const a = asks.get(f.id);
      if (a) {
        a.outcome = f.outcome;
        if (f.scope) a.scope = f.scope;
        a.end = f.time;
        a.durationMs = elapsed(a.start, a.end);
      } else incomplete = true;
      continue;
    }
    if (!step) {
      if (f.step != null) incomplete = true;
      continue;
    }
    switch (f.kind) {
      case "stepEnd":
        step.endSeq = f.seq;
        step.endedAt = f.time;
        break;
      case "model": {
        const timing = timings.get(f.seq);
        step.attempts.push({
          seq: f.seq,
          status: f.status,
          errorCode: f.errorCode,
          config: f.config.modelId ? f.config : (timing?.config ?? f.config),
          usage: f.usage,
          durationMs: timing ? elapsed(timing.time, timing.end) : null,
        });
        break;
      }
      case "call": {
        const tool = {
          callId: f.callId,
          seq: f.seq,
          name: f.name,
          ...(f.name === "cua" && { method: f.method, operations: [] }),
          requestedAt: f.time,
          resultAt: null,
          outcome: "pending",
          errorCode: null,
          approvals: [],
        };
        calls.set(f.callId, tool);
        step.tools.push(tool);
        break;
      }
      case "result": {
        const tool = step.tools.find((t) => t.callId === f.callId);
        if (!tool) {
          if (f.outcome === "not-started")
            step.tools.push({
              callId: f.callId,
              seq: f.seq,
              name: "unknown",
              outcome: f.outcome,
              errorCode: f.errorCode,
              requestedAt: null,
              resultAt: null,
              approvals: [],
            });
          else incomplete = true;
          break;
        }
        if (tool.resultSeq !== undefined) break;
        tool.resultSeq = f.seq;
        tool.resultAt = f.synthetic ? null : f.time;
        tool.outcome = f.outcome;
        tool.errorCode = f.errorCode;
        break;
      }
    }
  }
  // A crash can separate settlement from its end frame. Match only within
  // the same serial model step, never across turns or concurrent sessions.
  for (const f of ordered) {
    if (f.kind !== "timing" || f.settledSeq != null) continue;
    const step = steps.get(f.step);
    if (!step) continue;
    const committed = step.attempts.find((a) => a.seq >= f.seq && !timings.has(a.seq));
    if (committed) {
      if (!committed.config?.modelId && f.config) committed.config = f.config;
      continue;
    }
    step.attempts.push({
      seq: null,
      status: end || gap || f.abandoned ? "unsettled" : "running",
      config: f.config,
      durationMs: null,
      usage: { reason: "missing" },
    });
    if (end || gap || f.abandoned) incomplete = true;
  }
  if (end || gap)
    for (const a of asks.values())
      if (a.outcome === "pending") {
        a.outcome = "unknown";
        incomplete = true;
      }
  const list = [...steps.values()];
  for (const s of list) {
    const synthetic =
      interrupted && s === list.at(-1) && s.endSeq === end?.seq - 1 && s.endedAt === end?.time;
    s.durationMs = synthetic ? null : elapsed(s.startedAt, s.endedAt);
    if ((end && s.endSeq == null) || (s.endSeq != null && s.durationMs === null)) incomplete = true;
    s.usage = totalUsage(s.attempts);
    const approvals = [];
    for (const t of s.tools) {
      const blocked = t.approvals.find((a) => ["rejected", "cancelled", "unavailable"].includes(a.outcome));
      if (blocked && t.outcome !== "ok") t.outcome = blocked.outcome;
      if (t.outcome === "pending" && (end || gap)) t.outcome = "unknown";
      if (t.outcome === "unknown") incomplete = true;
      t.durationMs = elapsed(t.requestedAt, t.resultAt);
      t.waitMs = waiting(t.approvals);
      approvals.push(...t.approvals);
    }
    s.waitMs = waiting(approvals);
  }
  const attempts = list.flatMap((s) => s.attempts);
  const models = [...new Set(attempts.map((a) => a.config?.modelId).filter(Boolean))];
  const configIds = [...new Set(attempts.map((a) => a.config?.configId).filter(Boolean))];
  const snapshot = {
    ...version,
    productVersionId: version.versionId,
    configIds,
    versionId: fingerprint([version.versionId, configIds]),
  };
  const summary = {
    schemaVersion,
    traceId,
    sessionId,
    turn,
    startedAt: start?.time ?? null,
    endedAt: interrupted ? null : (end?.time ?? null),
    status,
    userStopped: end?.userStopped === true,
    errorCode: end?.errorCode ?? null,
    durationMs: interrupted ? null : elapsed(start?.time, end?.time),
    models,
    modelCalls: attempts.length,
    toolCalls: list.reduce((n, s) => n + s.tools.length, 0),
    usage: totalUsage(attempts),
    incomplete,
    versionId: snapshot.versionId,
  };
  return {
    summary,
    version: snapshot,
    steps: list,
    inputSeqs: messages,
    unlinkedApprovals: unlinked,
    longest: leaders(list, (s) => s.durationMs),
    mostTokens: leaders(list, (s) => (s.usage.complete ? s.usage.total : null)),
  };
}
