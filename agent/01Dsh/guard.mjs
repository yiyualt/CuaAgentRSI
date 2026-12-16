import { join } from "node:path";
export const name = "cua-policy";
export const inject = ["tools", "llm", "fs", "sandbox"];

async function send(kind, data) {
  const response = await fetch(process.env.CUA_CONTROL, {
    method: "POST",
    headers: { authorization: "Bearer " + process.env.CUA_TOKEN },
    body: JSON.stringify({ kind, ...data }),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("操作未获准");
  return response.json();
}

export function apply(ctx) {
  const grants = new Map();
  const identify = ({ callId, name, arguments: args }) => ({ callId, name, args });
  ctx.on("llm/stream", async function* (options, next) {
    await send("ready", {
      tools: ctx.tools
        .getAll()
        .map((t) => t.name)
        .sort(),
      pid: process.pid,
      rss: process.memoryUsage().rss,
    });
    for await (const chunk of next()) {
      if (chunk.type === "text-delta" && chunk.text) await send("delta", { text: chunk.text });
      yield chunk;
    }
  });
  ctx.on("tools/pre-execute", async (exec, next) => {
    if (!exec.callId || exec.parent || exec.host) return { kind: "deny", reason: "操作未获准" };
    const action = await send("inspect", identify(exec));
    if (!action.allowed) return { kind: "deny", reason: "操作超出可用范围" };
    const decision = await next();
    if (decision.kind !== "allow") return decision;
    return action.ask ? { kind: "ask", reason: "需要逐次授权" } : decision;
  });
  ctx.on("tools/execute", async (exec, next) => {
    const call = identify(exec);
    const { target } = await send("dispatch", call);
    if (target) grants.set(exec.callId, join(process.cwd(), target));
    try {
      const result = await next();
      await send("settled", {
        ...call,
        failed: !!result.isError,
        exitCode: result.exitCode ?? result.value?.exitCode ?? result.details?.exitCode,
      });
      return result;
    } finally {
      grants.delete(exec.callId);
    }
  });
  for (const kind of ["write", "edit"]) {
    ctx.on("fs/" + kind + "-intent", async (target, actor, next) => {
      if (!actor?.callId || actor.name !== kind || grants.get(actor.callId) !== target.targetKey)
        throw new Error("缺少本次文件授权");
      grants.delete(actor.callId);
      await send("intent", identify(actor));
      return next();
    });
  }
}
