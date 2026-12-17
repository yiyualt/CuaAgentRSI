import { writeFileSync, rmSync } from "node:fs";
import { restrict } from "./gateway.mjs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check, desktopPath, digest, snapshot } from "./workspace.mjs";
import { fetchPage, webUrl } from "./web-fetch.mjs";

export const name = "cua-guard";
export const inject = [
  "tools",
  "fs",
  "sandbox",
  "approval",
  "typertGateway",
  "connection",
  "sessionQuery",
  "web",
];
export const lifetime = 300000;
export function describe(root, action) {
  const preview = action.preview;
  if (preview.access) return preview.access + "\n结果将发送给当前模型。";
  const header = "目录 " + root + "\n";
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
  ctx.web.registerFetchProvider({ id: "cua-https", available: () => true, fetch: fetchPage });
  const workspace = snapshot(root, process.cwd(), [process.env.CUA_VENDOR], true);
  install(ctx, root, (name, args) => {
    if (name === "web_fetch") {
      const url = webUrl(args.url);
      return {
        scope: "访问 " + url.origin,
        preview: { access: "访问网页 " + url.href + "（含公开 HTTPS 跳转）" },
      };
    }
    if (name === "desktop_read") {
      const path = desktopPath(args);
      const action = args.operation === "list" ? "列出目录中的名称" : "读取文本文件";
      const access = action + " · 桌面" + (path === "." ? "" : "/" + path);
      return { scope: access, preview: { access } };
    }
    const action = workspace(name, args);
    if (name === "bash") action.scope = "执行命令 " + action.preview.command;
    if (name === "write") action.scope = "写入文件 " + action.path;
    if (name === "edit") action.scope = "编辑文件 " + action.path;
    return action;
  });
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
      const detail = describe(root, action);
      // The native card presents the complete request. Its audit reason identifies
      // the narrow host-validated scope, independent of model-supplied descriptions.
      if (action.scope)
        return { kind: "ask", reason: action.scope, displayReason: { en: detail, zh: detail } };
      return { kind: "ask", reason: detail };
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
      if (action.preview && !action.preview.access)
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
