import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { fromEnv } from "./config.js";

process.umask(0o077);
const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT 必须是有效端口号。");
const config = fromEnv();

// Do not mark another server's live runs as interrupted during recovery.
const lock = join(config.data, "server.pid");
if (existsSync(lock)) {
  const pid = Number(readFileSync(lock, "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("数据目录中的服务进程号无效。");
  try {
    process.kill(pid, 0);
    throw new Error("该工作目录已有 TinyRSIAgent 服务正在运行。");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    unlinkSync(lock);
  }
}
writeFileSync(lock, String(process.pid), { flag: "wx" });
process.once("exit", () => {
  if (existsSync(lock) && readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock);
});
const app = await createApp(config, { dev: process.argv.includes("--dev") });
const address = await app.listen({ host: "127.0.0.1", port });
console.log(`TinyRSIAgent  ${address}  ·  ${config.catalog.workspace}`);
if (config.catalog.notice) console.log(config.catalog.notice);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await app.close();
  });
}
