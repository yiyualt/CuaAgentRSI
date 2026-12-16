import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { basename, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { alias, runtimeId, type Catalog, type RuntimeId } from "../shared/protocol.js";

const modelConfig = (httpOrigin?: string) =>
  z
    .strictObject({
      id: alias,
      name: z.string().trim().min(1).max(80),
      baseUrl: z.url().refine((value) => {
        const u = new URL(value);
        return (
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash &&
          (u.protocol === "https:" ||
            (u.protocol === "http:" &&
              (["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) || u.origin === httpOrigin)))
        );
      }),
      model: z.string().trim().min(1).max(200),
      apiKeyEnv: z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
        .optional(),
      contextWindow: z.int().min(2048).default(32768),
      maxTokens: z.int().positive().default(4096),
      deepseekThinking: z.boolean().optional(),
      timeoutSec: z.int().positive().max(3600).optional(),
    })
    .refine((m) => m.maxTokens < m.contextWindow);
export type ModelConfig = z.infer<ReturnType<typeof modelConfig>>;

export function configuration(
  workspace: string,
  dataRoot: string,
  modelFile?: string,
  httpOrigin?: string,
  defaultRuntime: RuntimeId = "dsh",
) {
  const root = realpathSync(workspace);
  if (!statSync(root).isDirectory()) throw new Error("工作目录无效");
  const inside = (dir: string, file: string) => {
    const path = relative(dir, file);
    return path !== ".." && !path.startsWith(".." + sep);
  };
  const checkData = (dir: string) => {
    if (inside(root, dir) || inside(realpathSync(process.cwd()), dir)) {
      throw new Error("请将数据目录放在项目和工作目录外");
    }
  };
  checkData(resolve(dataRoot));
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const data = join(realpathSync(dataRoot), createHash("sha256").update(root).digest("hex").slice(0, 24));
  checkData(data);
  mkdirSync(data, { recursive: true, mode: 0o700 });
  checkData(realpathSync(data));

  const models = new Map<string, ModelConfig>();
  let notice: string | undefined;
  if (modelFile) {
    try {
      const entries = z
        .array(modelConfig(httpOrigin))
        .min(1)
        .parse(JSON.parse(readFileSync(modelFile, "utf8")));
      if (new Set(entries.map((m) => m.id)).size !== entries.length) throw new Error();
      for (const entry of entries) {
        if (entry.apiKeyEnv && !process.env[entry.apiKeyEnv]?.trim()) {
          notice = "部分模型缺少密钥，请检查服务端环境变量。";
        } else {
          models.set(entry.id, entry);
        }
      }
    } catch {
      notice = "无法加载模型配置。请检查文件、模型别名、地址与参数。";
    }
  } else {
    notice = "请在服务端配置模型，然后重新启动服务。";
  }
  const catalog: Catalog = {
    defaultRuntime,
    workspace: basename(root),
    notice,
    models: [...models.values()].map(({ id: modelId, name, baseUrl }) => {
      const { protocol, hostname } = new URL(baseUrl);
      return {
        modelId,
        name,
        transport: ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
          ? "local"
          : protocol === "https:"
            ? "https"
            : "http",
      };
    }),
    defaultModel: models.keys().next().value ?? null,
  };
  return { root, data, models, catalog };
}
export type Configuration = ReturnType<typeof configuration>;

function defaultDataRoot() {
  const current = join(homedir(), ".cuaagentrsi");
  const previous = join(homedir(), ".tinyrsiagent");
  return !existsSync(current) && existsSync(previous) ? previous : current;
}

export const fromEnv = (env: NodeJS.ProcessEnv = process.env) =>
  configuration(
    env.WORKSPACE || process.cwd(),
    env.CUA_AGENT_RSI_DATA || env.TINYRSI_DATA || defaultDataRoot(),
    env.CUA_AGENT_RSI_MODELS ?? env.TINYRSI_MODELS,
    env.CUA_AGENT_RSI_HTTP_ORIGIN,
    runtimeId.optional().parse(env.CUA_AGENT_RSI_DEFAULT_RUNTIME),
  );
