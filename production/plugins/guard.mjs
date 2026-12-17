import { writeFileSync, rmSync } from "node:fs";
import { presets, restrict } from "./gateway.mjs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check, desktopPath, digest, snapshot } from "./workspace.mjs";
import { fetchPage, webUrl } from "./web-fetch.mjs";
import { acceptsImages, desktopController } from "./computer-use.mjs";

export const name = "cua-guard";
export const inject = [
  "tools",
  "llm",
  "agents",
  "fs",
  "sandbox",
  "approval",
  "typertGateway",
  "connection",
  "permissionPresets",
  "web",
];
export const lifetime = 300000;

// Native tools keep DSH's own permission checks. The separate Desktop reader
// accesses data outside the session workspace and uses DSH's approval service.
function prepare(workspace, name, args) {
  if (name === "web_fetch") {
    webUrl(args.url);
    return {};
  }
  if (name === "desktop_read") {
    const path = desktopPath(args);
    const action = args.operation === "list" ? "列出目录中的名称" : "读取文本文件";
    return { externalRead: action + " · 桌面" + (path === "." ? "" : "/" + path) };
  }
  return workspace(name, args);
}

export function apply(ctx) {
  restrict(ctx.typertGateway, (id) => {
    const session = ctx.agents.get(id)?.session;
    return (
      session?.header.cwd === process.cwd() &&
      !session.header.origin &&
      session.header.agentPreset === "standard"
    );
  });
  process.once("disconnect", () => process.exit(1));
  const root = process.env.CUA_ROOT;
  ctx.web.registerFetchProvider({ id: "cua-https", available: () => true, fetch: fetchPage });
  const workspace = snapshot(root, process.cwd(), [process.env.CUA_VENDOR], true);
  install(ctx, workspace, desktopController(ctx));
  process.send?.({ type: "policy-ready" });
}

export function install(ctx, workspace, desktop) {
  const current = (exec) => ctx.permissionPresets.current(exec.agent.session);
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
      const mode = current(exec);
      if (!presets.has(mode)) return deny;
      if (mode === "read-only" && (exec.name === "write" || exec.name === "edit"))
        return { kind: "deny", reason: "当前会话仅可查看，无法修改文件。" };
      let action;
      try {
        if (desktop?.refused(exec.agent.session))
          return { kind: "deny", reason: "应用访问已拒绝，本轮不再执行工具。" };
        if (exec.name === "cua") {
          const route = exec.agent.session.requestHeader()?.config;
          action = desktop.prepare(exec, mode, await acceptsImages(ctx, route, exec.signal));
        } else {
          action = prepare(workspace, exec.name, exec.arguments);
        }
        if (action.reason) return { kind: "deny", reason: action.reason };
      } catch {
        return deny;
      }
      const result = await next();
      if (result.kind === "deny") return result;
      const ask =
        result.kind === "ask" || (action.externalRead !== undefined && mode !== "danger-full-access");
      const call = { action, mode, args: structuredClone(exec.arguments), authorized: !ask };
      calls.set(exec, call);
      if (!ask) return result;
      call.until = Date.now() + lifetime;
      let map = pending.get(exec.agent);
      if (!map) pending.set(exec.agent, (map = new Map()));
      if (map.has(exec.callId)) return deny;
      map.set(exec.callId, call);
      if (result.kind === "ask") return result;
      return { kind: "ask", reason: action.externalRead + "。结果将发送给当前模型。" };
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
      check(call.authorized && call.mode === current(exec) && !desktop?.refused(exec.agent.session));
      if (call.until) check(Date.now() < call.until);
      exec.signal?.throwIfAborted();
      action.verify?.();
      if (action.run) return action.run(next);
      if (action.commit || exec.name === "bash")
        writeFileSync(marker(exec.agent.session, exec.callId), exec.name, { mode: 0o600, flag: "wx" });
      if (action.commit) grants.add(exec);
      try {
        const result = await next();
        if (action.commit && !result.isError) {
          exec.signal?.throwIfAborted();
          check(!grants.has(exec) && call.mode === current(exec));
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
