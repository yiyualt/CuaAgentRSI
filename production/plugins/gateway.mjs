// DSH treats its login token as an owner. Its remoteAccess policy is skipped
// for owners. The pinned Gateway runs both unary and streaming calls through
// prepareInvocation. Reject unreviewed methods before resolving any arguments.
const methods = {
  session:
    "list search create selectModel rename prompt cancel page events observeEvent observeProjections state observeState wait follow projections control",
  sessionStatus: "follow mark",
  workspace:
    "initializeDefault follow insertBefore insertSessionBefore archiveSession unarchiveSession archiveAllSessions pinSession unpinSession",
  settings: "describe",
  models: "catalog",
  commands: "list",
  remoteAccess: "follow",
  job: "list",
  pluginEvents: "follow",
  deviceHub: "presence reportBrowserDetails reportRecognition",
  connectorAccounts: "watch",
  remoteConnection: "status",
};

export function restrict(gateway) {
  const prepare = gateway.prepareInvocation;
  if (typeof prepare !== "function") throw Error("不兼容的 DSH Gateway");
  gateway.prepareInvocation = async function (request, control) {
    const { namespace, method, args } = request;
    const input = args?.request ?? args;
    const allowed = Object.hasOwn(methods, namespace) && methods[namespace].split(" ").includes(method);
    if (
      !allowed ||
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
