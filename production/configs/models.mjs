import { readFileSync } from "node:fs";
import { z } from "zod";
const alias = z.string().regex(/^[a-zA-Z0-9][\w.-]{0,79}$/);
const modelConfig = (httpOrigin) =>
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

export function models(file, env = process.env) {
  if (!file) return [];
  let entries;
  try {
    entries = z
      .array(modelConfig(env.CUA_AGENT_RSI_HTTP_ORIGIN))
      .parse(JSON.parse(readFileSync(file, "utf8")));
    if (new Set(entries.map((m) => m.id)).size !== entries.length) throw Error();
  } catch {
    throw Error("模型配置无效，请核对别名、参数和网关。远程 HTTP 须显式指定 CUA_AGENT_RSI_HTTP_ORIGIN。");
  }
  return entries.map((m) => {
    const key = m.apiKeyEnv ? env[m.apiKeyEnv]?.trim() : undefined;
    if (m.apiKeyEnv && !key) throw Error("模型 " + m.id + " 缺少密钥，请设置 " + m.apiKeyEnv);
    const url = new URL(m.baseUrl);
    const risk = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ? "本机"
      : url.protocol === "https:"
        ? "远程 HTTPS"
        : "远程 HTTP 明文，密钥和内容可能被读取";
    return { ...m, key, label: m.name + " · " + risk + " · " + url.host };
  });
}
