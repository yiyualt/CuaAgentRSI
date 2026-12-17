// DSH controls native application consent and owns all window handles.
// Permit only atomic gestures. Separate key-down / mouse-down calls could
// leave input held between model requests or after a cancelled turn.
const passive = new Set([
  "getCapabilities",
  "listApps",
  "findApps",
  "getActionSchema",
  "getState",
  "listWindows",
  "listActions",
  "screenshot",
]);
const keyboard = new Set(["typeText", "pressKey", "paste"]);
const select = new Set(["getApp", "show", "activate", "launchApp"]);
const inputs = new Set([
  "click",
  "invoke",
  "drag",
  "mouseMove",
  "performAction",
  "pressKey",
  "scroll",
  "typeText",
  "paste",
  "setValue",
  "selectText",
]);
export const methodName = (method) =>
  passive.has(method) || select.has(method) || inputs.has(method) ? method : "unknown";

export function checkAction({ method, params } = {}, mode, vision) {
  if (!params || typeof params !== "object" || Array.isArray(params) || methodName(method) === "unknown")
    return "电脑操作参数无效，请按原生工具格式调用。";
  if (mode === "read-only" && (!passive.has(method) || method === "listApps" || method === "findApps"))
    return "当前会话仅可查看，不能启动应用或发送输入。";
  if (method === "screenshot" && !vision) return "当前模型未启用图像输入，请使用 getState 读取界面。";
  if (!vision && ("x" in params || "fromX" in params) && params.relative !== true)
    return "当前模型仅支持控件 ID 或相对坐标，请先用 getState 核对目标。";
  if (inputs.has(method) && (!params.appHandle || !params.windowId))
    return "请先读取目标窗口并明确指定 appHandle 和 windowId。";
  if (method === "getState" && ((params.maxElements ?? 0) > 600 || (params.maxDepth ?? 0) > 24))
    return "请缩小控件观察范围。";
}

// Use the same model metadata as DSH's native screenshot tool.
export async function acceptsImages(ctx, route, signal) {
  if (!route?.provider || !route.model) return false;
  const info = await ctx.llm.resolveModelInfo(route.provider, route.model, signal);
  return info.inputModalities?.includes("image") === true;
}

// DSH can enforce a saved denial without a new question in this turn.
function applicationRefused(error) {
  return error?.code === "APP_ACCESS_DENIED" || error?.code === "APP_ACCESS_REVOKED";
}

export function desktopController(ctx) {
  let enabled = false,
    generation = 0,
    owner,
    active;
  const rounds = new WeakMap();
  const current = (agent) => ctx.permissionPresets.current(agent.session);
  // Scope changes to DSH's own CUA section. Keep application consent,
  // foreground input policy and all other prompt sections untouched.
  ctx.on(
    "system-prompt/assemble",
    async (_assembly, { modelSelection, signal }, next) => {
      const assembly = await next();
      const cua = assembly.sections.find((s) => s.name === "computer-use:dsh-cua");
      // DSH assembles the prompt before it records this step's request header.
      if (!cua || (await acceptsImages(ctx, modelSelection, signal))) return assembly;
      cua.text = cua.text
        .replace("Accessibility and Screen Recording permissions", "Accessibility permission")
        .replace(/^## Screenshots\n[\s\S]*?(?=^## Simulated mouse)/m, "")
        .replace(" or take its screenshot. Absolute pixel coordinates require a returned screenshot.", ".")
        .replace("and are pixels in the latest returned screenshot by default", "and require relative: true")
        .replace("current accessibility observation or screenshot", "current accessibility observation");
      cua.text +=
        "\n\nThis route supports text only. Use cua with method getState and params {appHandle, windowId} for both initial observation and verification. Use element IDs or relative coordinates from a fresh observation. If the target is missing, report the limitation. Never request screen recording for this route.";
      return assembly;
    },
    { global: true },
  );
  function availability(value) {
    enabled = value;
    generation++;
    if (!value && owner) owner.agent.cancel({ kind: "user" });
    process.send?.({ type: "cua-availability", enabled: value });
  }
  ctx.inject(["cuaAccess", "cuaEnabled"], (scope) => {
    availability(true);
    scope.effect(() => () => availability(false));
  });
  ctx.on(
    "session/event",
    (session, event) => {
      if (event.type === "turn/start")
        rounds.set(session, { generation, tail: Promise.resolve(), windows: new Map() });
      if (event.type === "turn/end") {
        const round = rounds.get(session);
        rounds.delete(session);
        if (owner === round && !active) owner = undefined;
      }
    },
    { global: true },
  );

  // The root call holds exclusive use until the turn ends. The queue only
  // serializes calls within that same turn, never queues another user.
  function prepare(exec, mode, image) {
    const { agent } = exec,
      session = agent.session,
      round = rounds.get(session);
    if (!enabled) return { reason: "自动电脑操作插件未启用。" };
    if (!round || round.generation !== generation) return { reason: "本轮电脑操作已结束或插件已重新加载。" };
    if (round.refused) return { reason: "原生授权已拒绝或取消，本轮不再执行工具。" };
    if (
      session.header.agentPreset !== "standard" ||
      session.header.origin ||
      ctx.agents.get(session.id) !== agent ||
      !exec.toolStep ||
      !exec.definition
    )
      return { reason: "仅允许在标准主会话中调用电脑操作工具。" };
    const reason = checkAction(exec.arguments, mode, image);
    if (reason) return { reason };
    if (owner && owner !== round) return { reason: "另一会话正在操作电脑，请稍后重试。" };
    owner = round;
    round.agent = agent;

    const { method, params } = exec.arguments;
    const valid = () =>
      enabled &&
      owner === round &&
      rounds.get(session) === round &&
      !round.refused &&
      round.generation === generation &&
      current(agent) === mode &&
      !exec.signal.aborted;
    return {
      run(next) {
        const run = round.tail.then(async () => {
          if (!valid()) throw Error("电脑操作已停止或权限已更改。");
          const key = JSON.stringify([params.appHandle, params.windowId]);
          if (inputs.has(method)) {
            const seen = round.windows.get(key);
            if (
              !seen ||
              (params.snapshotId && params.snapshotId !== seen.snapshotId) ||
              (keyboard.has(method) && seen.focused !== true)
            )
              throw Error("窗口尚未观察或内容已改变，请通过 getState 重新核对。");
            // Consume the observation. Never repeat an uncertain input.
            round.windows.clear();
          }
          if (select.has(method) || ["getState", "screenshot"].includes(method)) round.windows.clear();
          active = { exec, method, round, valid };
          try {
            const result = await next();
            if (result.isError) {
              // Preserve DSH's diagnostic. Input may have taken effect, so require
              // a fresh observation before another input, without stopping the turn.
              round.windows.clear();
              if (applicationRefused(result.error?.info)) round.refused = true;
              return result;
            }
            if (round.refused) throw Error("原生授权已拒绝或取消，本轮不再执行工具。");
            if (!valid()) throw Error("电脑操作已中断，请先检查实际结果。");
            if ((method === "getState" || method === "screenshot") && params.windowId) {
              const state = result.value;
              if (
                state?.windowId === params.windowId &&
                (method === "screenshot" || state.appHandle === params.appHandle)
              ) {
                round.windows.set(key, {
                  snapshotId: state.snapshotId,
                  focused: state.focusedWindowId === params.windowId,
                });
                if (round.pendingRead === key) {
                  fact("readback");
                  round.pendingRead = undefined;
                }
              }
            }
            if (inputs.has(method)) {
              const sent = result.value?.dispatched;
              if (typeof sent === "boolean") fact("dispatch", { sent });
              if (sent !== false) round.pendingRead = key;
            }
            return result;
          } catch (error) {
            if (applicationRefused(error)) round.refused = true;
            throw error;
          } finally {
            active = undefined;
            if (rounds.get(session) !== round && owner === round) owner = undefined;
          }
        });
        round.tail = run.catch(() => {
          round.windows.clear();
        });
        return run;
      },
    };
  }

  function fact(phase, additional = {}) {
    if (!active) return;
    const { exec } = active;
    // Projection failures must never affect an approval answer or native input.
    try {
      ctx.emit("cua-agent/observation", exec.agent.session, exec.callId, { phase, ...additional });
    } catch {}
  }
  ctx.on(
    "cua/operation-submit",
    ({ sessionId, method, target, useSystemInput }) => {
      if (
        !active ||
        active.exec.agent.id !== sessionId ||
        (method !== active.method && !(active.method === "getApp" && method === "launchApp"))
      )
        return;
      const { round } = active;
      round.apps ??= new Map();
      if (target && !round.apps.has(target.appId)) round.apps.set(target.appId, round.apps.size + 1);
      fact("submit", {
        method: methodName(method),
        application: target ? round.apps.get(target.appId) : null,
        systemInput: useSystemInput === true,
      });
    },
    { global: true },
  );
  ctx.on(
    "user-questions/request",
    async (request, next) => {
      const q = request.questions?.[0];
      if (
        !active ||
        request.agent !== active.exec.agent ||
        q?.intent?.kind !== "approval" ||
        !["cua-app-access", "cua-system-input"].includes(q.id)
      )
        return next();
      const category = q.id === "cua-app-access" ? "application" : "system-input";
      const ticket = active;
      fact("ask", { category });
      let outcome = "cancelled",
        scope = "session";
      try {
        const response = await next();
        if (active !== ticket || !ticket.valid()) throw Error("授权请求已失效。");
        const answer =
          response?.answers?.length === 1 && response.answers[0].id === q.id ? response.answers[0] : null;
        const value = answer?.selected?.length === 1 && !answer.custom?.trim() ? answer.selected[0] : null;
        if (value && [q.intent.approve, q.intent.remember?.approve].includes(value)) outcome = "allowed-once";
        if (value && [q.intent.reject, q.intent.remember?.reject].includes(value)) outcome = "rejected";
        if (value && [q.intent.remember?.approve, q.intent.remember?.reject].includes(value))
          scope = "persistent";
        return response;
      } finally {
        if (active === ticket) {
          fact("decision", { category, outcome, scope });
          if (outcome !== "allowed-once") ticket.round.refused = true;
        }
      }
    },
    { global: true, prepend: true },
  );
  return { prepare, refused: (session) => rounds.get(session)?.refused === true };
}
