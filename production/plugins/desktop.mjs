import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readDesktop } from "./workspace.mjs";

export const name = "cua-desktop";
export const inject = ["tools"];

export async function apply(ctx) {
  const { defineTool } = await import(
    pathToFileURL(join(process.env.CUA_SOURCE, "packages/core/tools/lib/index.js"))
  );
  const { CUA_DESKTOP, CUA_DATA, CUA_MODELS, CUA_VENDOR } = process.env;
  const excluded = [CUA_DATA, CUA_MODELS, CUA_VENDOR].filter(Boolean);
  ctx.tools.register(
    defineTool({
      name: "desktop_read",
      description:
        "With one-time approval, list a single Desktop directory or read a UTF-8 text file up to 32 KiB. Hidden, credential and linked paths are restricted.",
      parameters: {
        operation: { type: "string", required: true, enum: ["list", "read"] },
        path: {
          type: "string",
          required: true,
          description: "Relative to the user's Desktop. Use . to list its top level.",
        },
      },
      output: {
        schema: { type: "string" },
        render: (_, text) => [{ type: "text", text }],
      },
      async execute(args, exec) {
        exec.signal?.throwIfAborted();
        try {
          return readDesktop(CUA_DESKTOP, args, excluded);
        } catch {
          throw Error("无法读取桌面目标。请检查相对路径、系统权限、文件类型和大小。");
        }
      },
    }),
  );
}
