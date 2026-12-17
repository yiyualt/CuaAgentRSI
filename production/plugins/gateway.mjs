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

function permissionDefault(args) {
  if (
    args?.ns !== "permission" ||
    !Number.isSafeInteger(args.expectedRevision) ||
    args.expectedRevision < 0 ||
    !Array.isArray(args.ops) ||
    args.ops.length !== 1
  )
    return false;
  const change = args.ops[0];
  return (
    change?.op === "set" &&
    Array.isArray(change.path) &&
    change.path.length === 1 &&
    change.path[0] === "defaultPreset" &&
    presets.has(change.value)
  );
}

export function restrict(gateway) {
  const prepare = gateway.prepareInvocation;
  if (typeof prepare !== "function") throw Error("不兼容的 DSH Gateway");
  gateway.prepareInvocation = async function (request, control) {
    const { namespace, method, args } = request;
    const input = args?.request ?? args;
    const allowed = Object.hasOwn(methods, namespace) && methods[namespace].split(" ").includes(method);
    if (
      !allowed ||
      (namespace === "commands" && method === "execute" && !permissionCommand(args)) ||
      (namespace === "settings" && method === "mutate" && !permissionDefault(args)) ||
      (namespace === "session" &&
        method === "create" &&
        ((input?.cwd !== undefined && input.cwd !== process.cwd()) ||
          (input?.agentPreset !== undefined && input.agentPreset !== "standard"))) ||
      (namespace === "session" &&
        method === "prompt" &&
        !input?.content?.every((part) => part.type === "text"))
    )
      throw Error("此操作不在受限工作区的授权范围内");
    return prepare.call(this, request, control);
  };
}
