import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { homedir } from "node:os";
import { existsSync, readdirSync, mkdirSync, realpathSync, rmSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { root, source, vendor, runtime } from "./source.mjs";
import { models } from "../production/configs/models.mjs";
import { persona, profile } from "../production/configs/web.mjs";
import { check, digest } from "../production/plugins/workspace.mjs";
import { providers } from "../production/plugins/provider.mjs";
import { modelVersions, productVersion } from "../production/plugins/trajectory/version.mjs";

function state(workspace, base) {
  const outside = (path) =>
    check(![workspace, root].some((dir) => path === dir || path.startsWith(dir + sep)));
  outside(resolve(base));
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const real = realpathSync(base);
  outside(real);
  const home = join(real, "dsh-web", digest(workspace).slice(0, 24));
  const view = join(home, "deepseek-harness/default-workspace");
  for (const dir of [dirname(home), home, dirname(view), join(home, "scratch")]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    check(realpathSync(dir) === dir);
  }
  check(lstatSync(home).uid === process.getuid() && !(lstatSync(home).mode & 0o077));
  // Scratch areas belong to individual sandboxed commands and never to a session.
  const scratch = join(home, "scratch");
  for (const child of readdirSync(scratch)) {
    if (/^command-[A-Za-z0-9]{6}$/.test(child))
      rmSync(join(scratch, child), { recursive: true, force: true });
  }
  rmSync(view, { recursive: true, force: true });
  mkdirSync(view, { mode: 0o700 });
  return { home, view };
}

export async function web(pin, signal, { env = process.env, plugins = [], onReady, debug } = {}) {
  const workspace = realpathSync(env.WORKSPACE || root);
  check(!workspace.startsWith(vendor + sep) && workspace !== vendor);
  const { home, view } = state(workspace, env.CUA_AGENT_RSI_DATA || join(homedir(), ".cuaagentrsi"));
  if (readdirSync(home).some((name) => name.startsWith("pending-")))
    console.warn("有操作在上次中断时未确认结果，请先核对文件和命令，切勿重复执行。");
  const file =
    env.CUA_AGENT_RSI_MODELS ??
    (existsSync(join(root, "models.local.json")) ? join(root, "models.local.json") : undefined);
  const catalog = models(file, env);
  const open = env.CUA_AGENT_RSI_NO_OPEN !== "1";
  const port = env.CUA_AGENT_RSI_PORT;
  if (port !== undefined) check(/^\d{1,5}$/.test(port) && Number(port) < 65536);
  const { loader, cli } = runtime(source);
  const patch = join(home, "production.yml"),
    login = join(home, "login.url");
  const route = await providers(catalog, home, signal);
  let child, timer, killer;
  function stop() {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
    killer ??= setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, 5000);
  }
  try {
    for (const file of [patch, login]) rmSync(file, { force: true });
    const extras = [...plugins];
    if (env.CUA_AGENT_RSI_TRACE !== "0") {
      extras.push({
        id: "cua-rsi-trajectory",
        name: join(root, "production/plugins/trajectory/host.mjs"),
        config: { version: productVersion(root, pin, persona), models: modelVersions(catalog) },
      });
    }
    const config = profile(home, route.providers, open, extras);
    writeFileSync(patch, JSON.stringify(config), {
      flag: "wx",
      mode: 0o600,
    });
    console.log("启动原生 DSH Web", cli);
    if (!catalog.length) console.log("未配置模型，仅查看历史。");
    signal.throwIfAborted();
    child = spawn(
      process.execPath,
      [
        "--import",
        pathToFileURL(loader).href,
        cli,
        "--profile",
        "web",
        "--patch",
        patch,
        "--host",
        "127.0.0.1",
        ...(port !== undefined ? ["--port", port] : []),
        ...(!open ? ["--no-open"] : []),
      ],
      {
        cwd: view,
        detached: true,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          ...route.env,
          PATH: dirname(process.execPath) + ":/usr/bin:/bin:/opt/homebrew/bin",
          HOME: home,
          DSH_HOME: home,
          TSX_TSCONFIG_PATH: join(source, "tsconfig.json"),
          DSH_PRIMARY_RUNTIME: "",
          DSH_PERMISSION_MODE: "workspace-write",
          LANG: "en_US.UTF-8",
          CUA_ROOT: workspace,
          CUA_DESKTOP: resolve(env.CUA_AGENT_RSI_DESKTOP || join(homedir(), "Desktop")),
          CUA_DATA: dirname(dirname(home)),
          CUA_MODELS: file ? realpathSync(file) : "",
          CUA_FAKE_IP: env.CUA_AGENT_RSI_FAKE_IP === "1" ? "1" : "0",
          CUA_VENDOR: vendor,
          CUA_SOURCE: source,
          CUA_COMMIT: pin.commit,
        },
      },
    );
    signal.addEventListener("abort", stop, { once: true });
    let ready = false,
      policy = false,
      failure = false,
      url,
      reason = "请检查 DSH 源码、原生配置和必要插件";
    function announce() {
      if (failure || !policy || !url || ready || signal.aborted) return;
      ready = true;
      clearTimeout(timer);
      writeFileSync(login, url.href + "\n", { flag: "wx", mode: 0o600 });
      console.log("DSH Web", url.origin, "本机登录链接保存在", login);
      onReady?.({ url: url.href, home, pid: child.pid });
    }
    timer = setTimeout(stop, 60000);
    child.on("message", (msg) => {
      if (msg?.type === "policy-ready") {
        policy = true;
        route.enable();
        announce();
      }
    });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => {
        debug?.(line.replace(/token=[^\s]+/g, "[hidden]"));
        if (/entries did not activate|entry did not activate|cua-guard .*Error/.test(line)) {
          failure = true;
          reason = "必要插件未激活，已停止服务";
          stop();
        }
        if (/EADDRINUSE|address already in use/i.test(line)) reason = "端口已占用，请检查 CUA_AGENT_RSI_PORT";
        const match = line.match(/http:\/\/127\.0\.0\.1:\d+\/\?[^\s]*token=[^\s]+/);
        if (match) {
          url = new URL(match[0]);
          announce();
        }
      });
    }
    const [code] = await once(child, "close");
    if (!signal.aborted)
      throw Error(
        "DSH Web 已退出 (" + code + ")，" + reason + "。若任务中断，请先核对文件与命令结果，勿重复提交。",
      );
  } finally {
    clearTimeout(timer);
    clearTimeout(killer);
    signal.removeEventListener("abort", stop);
    route.close();
    rmSync(login, { force: true });
    rmSync(patch, { force: true });
  }
}
