// DSH treats its login token as an owner. Its remoteAccess policy is skipped
// for owners. The pinned Gateway runs both unary and streaming calls through
// prepareInvocation. Reject unreviewed methods before resolving any arguments.
const methods = {
  session:
    "list search create selectModel rename prompt cancel page events observeEvent observeProjections state observeState wait follow projections control",
  sessionStatus: "follow mark",
  workspace:
    "initializeDefault follow insertBefore insertSessionBefore archiveSession unarchiveSession archiveAllSessions pinSession unpinSession",
  settings: "describe mutate",
  permissionPresets: "catalog",
  pluginManager: "listBundles listPlugins",
  pluginInventory: "list",
  cuaAccess:
    "systemStatus systemInputConfiguration applications applicationIcons requestPermission openSettings revoke retryApproval sessionApps sessionAppIcon previewAvailable animationsAvailable",
  models: "catalog",
  commands: "list execute",
  remoteAccess: "follow",
  job: "list",
  pluginEvents: "follow",
  deviceHub: "presence reportBrowserDetails reportRecognition",
  connectorAccounts: "watch",
  remoteConnection: "status",
};

export const presets = new Set(["read-only", "workspace-write", "danger-full-access"]);
const permissionLines = new Set(["/permission", ...Array.from(presets, (mode) => "/permission " + mode)]);

function permissionCommand(args) {
  return (
    Array.isArray(args?.submittedAttachments) &&
    args.submittedAttachments.length === 0 &&
    permissionLines.has(args.line)
  );
}

function only(value, keys) {
  return Object.keys(value ?? {}).every((key) => keys.includes(key));
}

function settingsChange(args) {
  if (
    !["permission", "ui-cua"].includes(args?.ns) ||
    !only(args, ["ns", "expectedRevision", "ops"]) ||
    !Number.isSafeInteger(args.expectedRevision) ||
    args.expectedRevision < 0 ||
    !Array.isArray(args.ops) ||
    args.ops.length !== 1
  )
    return false;
  const change = args.ops[0];
  return (
    change?.op === "set" &&
    only(change, ["op", "path", "value"]) &&
    Array.isArray(change.path) &&
    change.path.length === 1 &&
    (args.ns === "permission"
      ? change.path[0] === "defaultPreset" && presets.has(change.value)
      : ["enabled", "blockSystemInput", "blockAnimations", "blockPreview"].includes(change.path[0]) &&
        typeof change.value === "boolean")
  );
}

function access(method, args, sessionAllowed) {
  const appId = typeof args?.id === "string" && /^[a-f0-9]{64}$/.test(args.id);
  switch (method) {
    case "requestPermission":
    case "openSettings":
      return (
        only(args, ["permission", "locale"]) &&
        ["accessibility", "screenRecording"].includes(args?.permission) &&
        typeof args.locale === "string" &&
        /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(args.locale)
      );
    case "retryApproval":
    case "revoke":
      return appId && only(args, ["id"]);
    case "sessionAppIcon":
    case "sessionApps":
      return (
        only(args, method === "sessionApps" ? ["sessionId"] : ["sessionId", "id"]) &&
        typeof args?.sessionId === "string" &&
        sessionAllowed(args.sessionId) &&
        (method === "sessionApps" || appId)
      );
    default:
      return !Object.keys(args ?? {}).length;
  }
}

export function restrict(gateway, sessionAllowed = () => false) {
  const prepare = gateway.prepareInvocation;
  if (typeof prepare !== "function") throw Error("不兼容的 DSH Gateway");
  gateway.prepareInvocation = async function (request, control) {
    const { namespace, method, args } = request;
    const input = args?.request ?? args;
    const allowed = Object.hasOwn(methods, namespace) && methods[namespace].split(" ").includes(method);
    if (
      !allowed ||
      (namespace === "cuaAccess" && !access(method, args, sessionAllowed)) ||
      (namespace === "pluginInventory" && !only(args, [])) ||
      (namespace === "pluginManager" &&
        (method === "listBundles"
          ? !only(args, ["options"]) || Object.keys(args?.options ?? {}).length
          : Object.keys(args ?? {}).length)) ||
      (namespace === "commands" && method === "execute" && !permissionCommand(args)) ||
      (namespace === "settings" && method === "mutate" && !settingsChange(args)) ||
      (namespace === "session" &&
        method === "create" &&
        ((input?.cwd !== undefined && input.cwd !== process.cwd()) ||
          (input?.agentPreset !== undefined && input.agentPreset !== "standard"))) ||
      (namespace === "session" &&
        method === "prompt" &&
        !input?.content?.every((part) => part.type === "text"))
    )
      throw Error("此操作不在受限工作区的授权范围内");
    const call = await prepare.call(this, request, control);
    // The built-in cards come from DSH slots. No package data or installation
    // targets are needed. Keep DSH argument checks and principal checks first.
    if (namespace === "pluginManager") return { ...call, method: () => [] };
    if (namespace === "pluginInventory")
      return {
        ...call,
        method: async function (...params) {
          const view = await Reflect.apply(call.method, this, params);
          return {
            managementAvailable: view.managementAvailable,
            entries: view.entries
              .filter((x) => x.moduleName === "@deepseek-ai/dsh-cua-macos")
              .map(({ diagnostic, ...entry }) => entry),
          };
        },
      };
    return call;
  };
}
