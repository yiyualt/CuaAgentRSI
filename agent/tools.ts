import {
  constants,
  lstatSync,
  openSync,
  closeSync,
  readSync,
  fstatSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { join, resolve, sep, isAbsolute } from "node:path";
import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";

export const toolNames = ["list_workspace", "read_text"];
const sensitive =
  /^(?:\.|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.|$)|secrets?(?:\.|$))|(?:\.local\.json|\.(?:env|pem|key|p12|pfx|keystore))$/i;
const denied = "只允许访问工作目录内的普通文件和目录。";
const maxBytes = 32 * 1024;

// Resolve one segment at a time. A symlink is disallowed even if its target is inside the workspace.
function checkedPath(root: string, input: string) {
  if (isAbsolute(input) || input.includes("\\") || /[\0-\x1f:]/.test(input)) throw new Error(denied);
  let target = root;
  for (const part of input.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." || sensitive.test(part)) throw new Error(denied);
    target = join(target, part);
    if (lstatSync(target).isSymbolicLink()) throw new Error(denied);
  }
  if (target !== root && !realpathSync(target).startsWith(root + sep)) throw new Error(denied);
  return resolve(target);
}

export function accessWorkspace(root: string, path: string, list: boolean) {
  try {
    const target = checkedPath(root, path);
    if (list) {
      const entries = readdirSync(target, { withFileTypes: true })
        .filter((e) => (e.isFile() || e.isDirectory()) && !sensitive.test(e.name))
        .map((e) => e.name + (e.isDirectory() ? "/" : ""))
        .sort();
      return (
        entries.slice(0, 100).join("\n") + (entries.length > 100 ? "\n[仅显示前 100 项]" : "") || "目录为空。"
      );
    }
    const info = lstatSync(target);
    if (!info.isFile() || info.nlink !== 1) throw new Error(denied);
    const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (stat.dev !== info.dev || stat.ino !== info.ino || stat.nlink !== 1) throw new Error(denied);
      const buffer = Buffer.alloc(maxBytes + 1);
      const bytes = readSync(fd, buffer, 0, buffer.length, 0);
      const chunk = buffer.subarray(0, Math.min(maxBytes, bytes));
      if (chunk.includes(0)) throw new Error("仅支持 UTF-8 文本。");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(chunk, { stream: bytes > maxBytes });
      return text + (bytes > maxBytes ? "\n[仅显示前 32 KiB]" : "") || "文件为空。";
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof Error && (error.message === denied || error.message === "仅支持 UTF-8 文本。"))
      throw error;
    throw new Error("文件或目录不存在，或无法作为文本读取。");
  }
}

export function workspaceTools(root: string) {
  return toolNames.map((name) => {
    const list = name === "list_workspace";
    return defineTool({
      name,
      label: list ? "查看目录" : "读取文件",
      description: list
        ? "List a workspace directory. Use '.' for the root."
        : "Read a UTF-8 file from the workspace.",
      parameters: Type.Object({
        path: Type.String({ description: "Relative path", minLength: 1, maxLength: 1024 }),
      }),
      async execute(_id, { path }, signal) {
        signal?.throwIfAborted();
        const text = accessWorkspace(root, path, list);
        return { content: [{ type: "text", text }], details: {} };
      },
    });
  });
}
