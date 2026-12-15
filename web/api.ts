import type { ZodType } from "zod";
import { apiError } from "../shared/protocol.js";

export async function api<T>(path: string, schema: ZodType<T>, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(
      "/api" + path,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
  } catch {
    throw new Error("无法连接本机服务，请检查服务状态。");
  }
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(apiError.safeParse(result).data?.message ?? "服务暂时不可用，请稍后重试。");
  const validated = schema.safeParse(result);
  if (!validated.success) throw new Error("数据格式异常，请重新加载页面。");
  return validated.data;
}
