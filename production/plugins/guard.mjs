import { writeFileSync, rmSync } from "node:fs";
import { restrict } from "./gateway.mjs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check, digest, snapshot } from "./workspace.mjs";

export const name = "cua-guard";
export const inject = ["tools", "fs", "sandbox", "approval", "typertGateway", "connection", "sessionQuery"];
export const lifetime = 300000;
export function describe(root, action) {
  const preview = action.preview;
  const header = "仅允许本次操作，五分钟内有效。目录 " + root + "\n";
  if (preview.command) return header + "命令 " + preview.command;
  return (
    header +
    "文件 " +
    action.path +
    "\n修改前\n" +
    (preview.before ?? "（新文件）") +
    "\n修改后\n" +
    preview.after
  );
}

export function apply(ctx) {
  restrict(ctx.typertGateway);
  process.once("disconnect", () => process.exit(1));
  const root = process.env.CUA_ROOT;
  const prepare = snapshot(root, process.cwd(), [process.env.CUA_VENDOR], true);
  install(ctx, root, prepare);
  process.send?.({ type: "policy-ready" });
}

export function install(ctx, root, prepare) {
  const pending = new WeakMap();
  const grants = new WeakSet();
  const calls = new WeakMap();
  const marker = (session, id) =>
    join(process.env.DSH_HOME, "pending-" + digest(JSON.stringify([session.id, id])));
  ctx.on("session/event", (session, event) => {
    if (event.type === "tool/result") rmSync(marker(session, event.data.message.toolCallId), { force: true });
  });
  const deny = { kind: "deny", reason: "操作超出可用范围或文件已改变。" };
  ctx.on(
    "tools/pre-execute",
    async (exec, next) => {
      if (
        !exec.agent ||
        !exec.callId ||
        exec.host ||
        exec.parent ||
        exec.agent.session.header.cwd !== process.cwd()
      )
        return deny;
      let action;
      try {
        action = prepare(exec.name, exec.arguments);
      } catch {
        return deny;
      }
      const result = await next();
      if (result.kind === "deny") return result;
      const call = { action, args: structuredClone(exec.arguments), until: Date.now() + lifetime };
      calls.set(exec, call);
      if (!action.preview) return result;
      let map = pending.get(exec.agent);
      if (!map) pending.set(exec.agent, (map = new Map()));
      if (map.has(exec.callId)) return deny;
      map.set(exec.callId, call);
      return { kind: "ask", reason: describe(root, action) };
    },
    { prepend: true },
  );

  ctx.on(
    "approval/request",
    async (req, next) => {
      const map = pending.get(req.agent);
      const call = map?.get(req.callId);
      if (!call) return "rejected";
      map.delete(req.callId);
      let timeout;
      try {
        const remaining = call.until - Date.now();
        if (remaining <= 0) return "cancelled";
        const expiry = AbortSignal.timeout(remaining);
        req.signal = req.signal ? AbortSignal.any([req.signal, expiry]) : expiry;
        const answer = await Promise.race([
          next(),
          new Promise((resolve) => {
            timeout = setTimeout(() => resolve("cancelled"), Math.max(0, call.until - Date.now()));
          }),
        ]);
        if (answer !== "allowed-once") return answer;
        if (req.signal?.aborted || Date.now() >= call.until) return "cancelled";
        call.action.verify?.();
        call.authorized = true;
        return answer;
      } catch {
        return "rejected";
      } finally {
        clearTimeout(timeout);
      }
    },
    { prepend: true },
  );

  ctx.on(
    "tools/execute",
    async (exec, next) => {
      const call = calls.get(exec);
      calls.delete(exec);
      check(call && isDeepStrictEqual(call.args, exec.arguments));
      const { action } = call;
      if (action.preview) check(call.authorized && Date.now() < call.until);
      exec.signal?.throwIfAborted();
      action.verify?.();
      if (action.preview)
        writeFileSync(marker(exec.agent.session, exec.callId), exec.name, { mode: 0o600, flag: "wx" });
      if (action.commit) grants.add(exec);
      try {
        const result = await next();
        if (action.commit && !result.isError) {
          exec.signal?.throwIfAborted();
          check(!grants.has(exec));
          action.commit();
        }
        return result;
      } finally {
        grants.delete(exec);
      }
    },
    { prepend: true },
  );
  for (const kind of ["write", "edit"]) {
    ctx.on(
      "fs/" + kind + "-intent",
      async (target, actor, next) => {
        check(
          actor?.name === kind &&
            grants.delete(actor) &&
            target.targetKey === join(process.cwd(), actor.arguments.file_path),
        );
        return next();
      },
      { prepend: true },
    );
  }
}
