import { createHash, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

export const root = dirname(import.meta.dirname);
export const vendor = join(root, "vendor");
export const source = join(vendor, "deepseek-harness");
const journal = join(vendor, "sync.json");
const worker = join(vendor, "worker.json");
const pnpm = join(root, "node_modules/pnpm/bin/pnpm.cjs");
const manifest = (dir) => join(dir, ".git/cua-source.json");
const receipt = (dir) => join(dir, ".git/cua-build.json");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const stat = (file) => lstatSync(file, { throwIfNoEntry: false });
const env = {
  PATH: dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
  HOME: process.env.HOME,
  LANG: "en_US.UTF-8",
  CI: "true",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  npm_config_update_notifier: "false",
};
function atomic(file, data) {
  const temp = file + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  renameSync(temp, file);
}
function plain(dir) {
  if (!stat(dir)?.isDirectory() || realpathSync(dir) !== dir) throw Error("目录无效或含链接，已保留 " + dir);
}
export function lock() {
  if (!stat(vendor)) mkdirSync(vendor, { mode: 0o700, recursive: true });
  plain(vendor);
  const file = join(vendor, "instance.sqlite");
  if (stat(file) && (!stat(file).isFile() || stat(file).nlink !== 1)) throw Error("实例锁路径异常");
  const db = new DatabaseSync(file);
  try {
    // The OS releases the write lock even on SIGKILL. Never unlink a live lock.
    db.exec("BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS instance (pid INTEGER)");
  } catch {
    db.close();
    throw Error("已有实例正在准备或运行，或实例锁不可用。");
  }
  // A detached fetch or build may outlive a launcher killed without a signal handler.
  try {
    if (stat(worker)) {
      const { pid } = read(worker);
      if (!Number.isSafeInteger(pid) || pid <= 1) throw Error("构建进程记录无效，请核对 " + worker);
      try {
        process.kill(-pid, 0);
        throw Error("上一次准备进程仍在运行，请等它退出后重试。");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
        rmSync(worker);
      }
    }
    return () => db.close();
  } catch (error) {
    db.close();
    throw error;
  }
}
export function validate(pin) {
  if (
    typeof pin?.repository !== "string" ||
    !/^https:\/\/[\w.-]+(?::\d+)?\/[\w./-]+$/.test(pin.repository) ||
    new URL(pin.repository).href !== pin.repository ||
    typeof pin.commit !== "string" ||
    !/^[0-9a-f]{40}$/.test(pin.commit) ||
    Object.keys(pin).length !== 2
  )
    throw Error("请检查 dsh.lock.json 的 HTTPS 仓库地址和完整提交 ID。");
  return pin;
}
function git(dir, ...args) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    env,
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
export function inspect(dir, pin) {
  plain(dir);
  plain(join(dir, ".git"));
  if (!stat(manifest(dir))?.isFile()) throw Error("缺少受管记录，保留 " + dir);
  const current = validate(read(manifest(dir)));
  if (
    (pin && !isDeepStrictEqual(current, pin)) ||
    git(dir, "remote", "get-url", "--all", "origin") !== current.repository ||
    git(dir, "rev-parse", "--show-toplevel") !== dir ||
    git(dir, "rev-parse", "HEAD") !== current.commit ||
    git(dir, "rev-parse", "--abbrev-ref", "HEAD") !== "HEAD" ||
    git(dir, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")
  )
    throw Error("来源、提交或工作区有变动，请先保存本地修改并核对 " + dir);
  if (
    read(join(dir, "package.json")).packageManager !==
      "pnpm@" + read(join(root, "package.json")).dependencies.pnpm ||
    !stat(join(dir, "pnpm-lock.yaml"))?.isFile() ||
    !stat(join(dir, "apps/cli/src/bin.ts"))?.isFile()
  )
    throw Error("DSH 清单、pnpm 版本或源码入口不匹配。");
  return current;
}
export function run(argv, cwd, phase, signal) {
  console.log(phase);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (child.pid) atomic(worker, { pid: child.pid });
    let killer;
    const stop = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
      killer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 5000);
    };
    signal.addEventListener("abort", stop, { once: true });
    let last = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        last = (last + chunk).slice(-1200);
      });
    const ticker = setInterval(() => console.log(phase + " …"), 30000);
    child.on("error", reject);
    child.on("close", (code) => {
      signal.removeEventListener("abort", stop);
      clearInterval(ticker);
      clearTimeout(killer);
      if (child.pid) rmSync(worker, { force: true });
      if (code === 0 && !signal.aborted) return resolve();
      const detail = last.match(/(?:ERR_[A-Z_]+|E[A-Z]{4,}|fatal: [^\n]{1,100})/)?.[0] ?? "";
      reject(Error(phase + "失败 " + detail + "。请检查网络、版本及磁盘空间后重试。"));
    });
  });
}
async function download(pin, signal, fetchSource) {
  const temp = mkdtempSync(join(vendor, "fetch-"));
  try {
    git(temp, "init", "-q");
    git(temp, "remote", "add", "origin", pin.repository);
    await fetchSource(
      ["git", "-c", "http.followRedirects=false", "fetch", "--no-tags", "--depth=1", "origin", pin.commit],
      temp,
      "下载 DSH 源码",
      signal,
    );
    git(temp, "checkout", "--detach", "-q", pin.commit);
    atomic(manifest(temp), pin);
    inspect(temp, pin);
    return temp;
  } catch (e) {
    rmSync(temp, { recursive: true, force: true });
    throw e;
  }
}
export function runtime(dir) {
  const loader = createRequire(join(dir, "package.json")).resolve("tsx/esm");
  if (!realpathSync(loader).startsWith(dir + "/node_modules/")) throw Error("DSH 加载器不在受管目录");
  return { loader, cli: join(dir, "apps/cli/src/bin.ts") };
}
function fingerprint(dir, pin) {
  const { loader, cli } = runtime(dir);
  // The Swift executable is built on demand. Check its JS entry points
  // separately so a previously verified web build can be reused.
  if (process.platform === "darwin") {
    for (const part of [
      "client/ui-plugin-manager/lib/client.js",
      "computer-use/cua/lib/client.js",
      "computer-use/cua/lib/index.js",
      "computer-use/cua/lib/runtime-group.js",
      "computer-use/cua-macos/lib/index.js",
    ]) {
      const info = stat(join(dir, "packages", part));
      if (!info?.isFile() || !info.size) throw Error("缺少 DSH 电脑操作组件 " + part);
    }
  }
  const files = [
    loader,
    cli,
    ...[
      "tsconfig.json",
      "pnpm-lock.yaml",
      "node_modules/.modules.yaml",
      "packages/bundle/web-app/lib/index.js",
      "packages/sandbox/sandbox-local/lib/index.js",
      "packages/client/ui-chat/lib/client.js",
      "packages/client/ui-approval/lib/client.js",
      "apps/web/dist/index.html",
    ].map((f) => join(dir, f)),
  ];
  for (const match of readFileSync(files.at(-1), "utf8").matchAll(
    /(?:src|href)="(?:\.?\/)?(assets\/[^"]+)"/g,
  ))
    files.push(join(dir, "apps/web/dist", match[1]));
  return {
    pin,
    node: process.version,
    pnpm: read(join(root, "node_modules/pnpm/package.json")).version,
    platform: process.platform,
    arch: process.arch,
    hashes: files.map(hash),
  };
}
async function build(pin, signal) {
  try {
    if (isDeepStrictEqual(read(receipt(source)), fingerprint(source, pin))) {
      console.log("复用已核验的 DSH 源码与构建");
      return;
    }
  } catch {
    /* Missing artifacts require a complete rebuild. */
  }
  rmSync(receipt(source), { force: true });
  await run([process.execPath, pnpm, "install", "--frozen-lockfile"], source, "安装锁定依赖", signal);
  await run([process.execPath, pnpm, "run", "build"], source, "构建 DSH Web", signal);
  inspect(source, pin);
  const record = fingerprint(source, pin);
  signal.throwIfAborted();
  atomic(receipt(source), record);
  console.log("DSH 构建核验完成");
}
function recover() {
  if (!stat(journal)) return;
  const { backup, before, after } = read(journal);
  validate(before);
  validate(after);
  if (!/^backup-[a-f0-9-]{36}$/.test(backup)) throw Error("同步记录异常，已保留所有检出。");
  const old = join(vendor, backup);
  if (stat(old)) {
    inspect(old, before);
    if (stat(source)) {
      plain(source);
      if (!isDeepStrictEqual(read(manifest(source)), after)) throw Error("无法确认新版本，已保留两份检出。");
      renameSync(source, join(vendor, "incomplete-" + randomUUID()));
    }
    renameSync(old, source);
  }
  inspect(source, before);
  rmSync(journal);
  console.log("已恢复原检出 " + before.commit + "，请核对 dsh.lock.json");
}
export async function prepare(sync, signal, fetchSource = run) {
  recover();
  const pin = validate(read(join(root, "dsh.lock.json")));
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (!(
    (major === 24 && minor * 1000 + patch >= 22003) ||
    (major === 26 && minor * 1000 + patch >= 13001) ||
    major > 26
  ))
    throw Error("请使用 Node.js ^24.22.3 或 >=26.13.1。");
  if (
    !existsSync(pnpm) ||
    read(join(root, "node_modules/pnpm/package.json")).version !==
      read(join(root, "package.json")).dependencies.pnpm
  )
    throw Error("请先执行 npm ci 安装锁定的 pnpm。");
  git(root, "--version");
  console.log("DSH", pin.repository, pin.commit);
  if (!stat(source)) {
    const temp = await download(pin, signal, fetchSource);
    if (stat(source)) throw Error("目标目录已存在，保留 " + temp);
    renameSync(temp, source);
  }
  const before = inspect(source);
  if (!isDeepStrictEqual(before, pin)) {
    if (!sync) throw Error("锁定版本已改变，请停止实例后执行 npm run dsh:sync。");
    const temp = await download(pin, signal, fetchSource);
    const backup = "backup-" + randomUUID();
    inspect(source, before);
    atomic(journal, { before, after: pin, backup });
    try {
      renameSync(source, join(vendor, backup));
      renameSync(temp, source);
      await build(pin, signal);
      rmSync(journal);
    } catch (e) {
      recover();
      throw e;
    }
    console.log("原版本保留在 vendor/" + backup);
  } else await build(pin, signal);
  return pin;
}
