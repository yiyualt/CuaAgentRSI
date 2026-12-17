// Simulate only the native JSONL channel. DSH still owns the tool, permission
// store, prompts, scoped handles and session lifecycle. Never launch an app.
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const { GUIDANCE } = await import(
  pathToFileURL(join(process.env.CUA_SOURCE, "packages/computer-use/cua-macos/lib/index.js"))
);
const { installCua, CuaConfig } = await import(
  pathToFileURL(join(process.env.CUA_SOURCE, "packages/computer-use/cua/lib/index.js"))
);
export const inject = ["computerUse", "tools", "systemPrompt", "subprocess", "agents"];
export const name = "test-computer";
function createChannel(screenRecording) {
  const stdin = new PassThrough(),
    stdout = new PassThrough(),
    closed = Promise.withResolvers();
  let code = "hidden",
    content = "";
  createInterface({ input: stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    const appHandle = params?.appHandle ?? params?.selector;
    const windows = [
      {
        windowId: "w",
        appName: appHandle,
        title: "PRIVATE_WINDOW",
        bounds: { x: 0, y: 0, width: 300, height: 400 },
        isOnScreen: true,
        onCurrentSpace: true,
      },
    ];
    let result, error;
    switch (method) {
      case "permissionStatus":
        result = {
          platform: "darwin",
          accessibility: true,
          screenRecording,
          helper: { pid: 1 },
          parent: { pid: 2 },
        };
        break;
      case "getApp":
        result = {
          appHandle,
          name: appHandle,
          running: true,
          authorization: {
            id: (appHandle === "Browser" ? "a" : appHandle === "Notes" ? "b" : "c").repeat(64),
            name: appHandle,
          },
        };
        break;
      case "getState":
        result = {
          appHandle,
          focusedWindowId: "w",
          windowId: params.windowId ?? null,
          windows,
          snapshotId: "s",
          tree: "PRIVATE_TREE " + (appHandle === "Browser" ? code : content),
          truncated: false,
        };
        break;
      case "listWindows":
        result = windows;
        break;
      case "performAction":
        error = {
          code: "NATIVE_ERROR",
          message: "Accessibility perform AXShowMenu failed with error -25204",
        };
        break;
      case "click":
        code = "PRIVATE_CODE";
        result = { dispatched: true };
        break;
      case "typeText":
        content = params.text;
        result = { dispatched: true };
        break;
      case "getCapabilities":
        result = { permissions: { accessibility: true, screenRecording }, sessionLocked: false };
        break;
      case "screenshot":
        result = {
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4z8AAAAMBAQCc479ZAAAAAElFTkSuQmCC",
          pixelWidth: 1,
          pixelHeight: 1,
          windowId: params.windowId,
          bounds: windows[0].bounds,
          coordinateSpace: "window-points",
        };
        break;
      default:
        result = {};
    }
    appendFileSync(join(process.env.DSH_HOME, "observed.log"), method + "\n");
    stdout.write(JSON.stringify({ id, result, error }) + "\n");
  });
  return {
    stdin,
    stdout,
    done: closed.promise,
    waitForClose: () => closed.promise,
    close() {
      stdin.end();
      stdout.end();
      closed.resolve();
    },
  };
}
export function apply(ctx, config) {
  installCua(ctx, CuaConfig({ agentPreset: false, offerSkill: false }), {
    helperPath: process.execPath,
    createChannel: () => createChannel(config?.screenRecording === true),
    acceptsPidSelector: true,
    permissionParameters: () => ({}),
    getGuidance: () => GUIDANCE,
    capabilities: {
      platform: "macos",
      systemInput: true,
      methods: [
        "getCapabilities",
        "getApp",
        "getState",
        "listWindows",
        "performAction",
        "click",
        "typeText",
        "screenshot",
        "toggleMouse",
        "sendKeyEvent",
      ],
      appLevelAccessibility: true,
      keyboard: ["app"],
      browser: false,
      coordinateSpace: "screenshot-pixels",
    },
  });
}
