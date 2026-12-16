import {
  constants,
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

const sensitive =
  /^(?:\.|node_modules$|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.|$)|secrets?(?:\.|$))|(?:\.local\.json|\.(?:env|pem|key|p12|pfx|keystore))$/i;
const limit = 32768;
export const digest = (text) => createHash("sha256").update(text).digest("hex");
export function check(value) {
  if (!value) throw new Error("操作超出授权范围或文件已经改变。");
}
function safe(part) {
  return part && part.length < 256 && !sensitive.test(part) && !/[\\:\x00-\x1f\x7f]/.test(part);
}
function relative(input) {
  const path = input?.replace(/^\.\/+/, "");
  check(path && path.length <= 1024 && path.split("/").every(safe));
  return path;
}
function textOnly(text) {
  check(
    typeof text === "string" &&
      !text.includes("\0") &&
      Buffer.byteLength(text) <= limit &&
      Buffer.from(text).toString() === text,
  );
  return text;
}
function inspect(root, path) {
  const target = join(root, path);
  check(realpathSync(dirname(target)) === dirname(target));
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return { target, body: null, stamp: "new" };
  check(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    check(info.ino === stat.ino && info.dev === stat.dev && info.nlink === 1 && info.size <= limit);
    const body = textOnly(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(fd)),
    );
    return {
      target,
      body,
      mode: info.mode & 0o777,
      stamp: [info.dev, info.ino, info.ctimeMs, digest(body)].join("-"),
    };
  } finally {
    closeSync(fd);
  }
}

// Validate the requested scope without touching the desktop before approval.
function desktopName(part) {
  return (
    safe(part) &&
    !/^(?:~\$|vendor$|login\.url$|(?:passwords?|tokens?|api[_-]?keys?)(?:\.|$))|[\p{Cf}\p{Zl}\p{Zp}]/iu.test(
      part,
    )
  );
}
export function desktopPath({ operation, path }) {
  check(operation === "list" || operation === "read");
  if (operation === "list" && path === ".") return path;
  const name = relative(path);
  check(name.split("/").every(desktopName));
  return name;
}

export function readDesktop(root, args, excluded = []) {
  const path = desktopPath(args);
  const target = join(root, path);
  // On case-insensitive volumes another spelling can refer to the same data directory.
  const key = (file) => file.normalize("NFC").toLowerCase();
  const blocked = excluded.map(key);
  const allowed = (file) => !blocked.some((dir) => key(file) === dir || key(file).startsWith(dir + "/"));
  check(allowed(target) && realpathSync(target) === target);
  if (args.operation === "read") {
    const { body } = inspect(root, path);
    check(body !== null);
    return body;
  }
  const entries = [];
  const dir = opendirSync(target);
  let remaining = limit;
  try {
    for (let entry; (entry = dir.readSync());) {
      if (!desktopName(entry.name) || !allowed(join(target, entry.name))) continue;
      if (!entry.isFile() && !entry.isDirectory()) continue;
      const name = entry.name + (entry.isDirectory() ? "/" : "");
      if (entries.length === 200 || (remaining -= Buffer.byteLength(name) + 1) < 0)
        return entries.join("\n") + "\n（列表已截断）";
      entries.push(name);
    }
    return entries.join("\n") || "（没有可列出的条目）";
  } finally {
    dir.closeSync();
  }
}

// Only eligible regular text files reach the command's read-only view.
export function snapshot(root, view, excluded = [], fresh = false) {
  check(realpathSync(root) === root && !excluded.some((dir) => root === dir || root.startsWith(dir + "/")));
  if (!fresh) rmSync(view, { recursive: true, force: true });
  const files = new Map();
  let entries = 0,
    bytes = 0;
  function walk(dir, depth) {
    check(depth < 48);
    if (dir || !fresh) mkdirSync(join(view, dir), { mode: 0o700 });
    check(realpathSync(join(root, dir)) === join(root, dir));
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (!safe(entry.name)) continue;
      const path = join(dir, entry.name);
      if (excluded.includes(join(root, path))) continue;
      check(++entries <= 20000);
      if (entry.isDirectory()) walk(path, depth + 1);
      if (!entry.isFile()) continue;
      let item;
      try {
        item = inspect(root, path);
      } catch {
        continue;
      }
      if (item.body === null) continue;
      bytes += Buffer.byteLength(item.body);
      check(bytes <= 64 * 1024 * 1024);
      writeFileSync(join(view, path), item.body, { flag: "wx", mode: 0o600 });
      files.set(path, item.stamp);
    }
  }
  walk("", 0);
  return (name, args) => {
    check(
      args &&
        !("sandbox_permissions" in args) &&
        !("justification" in args) &&
        !("run_in_background" in args),
    );
    if (name === "bash") {
      // No shell operators, redirections, nested interpreters or background jobs.
      check(process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec"));
      check(Object.keys(args).every((k) => ["command", "description", "timeoutMs", "workdir"].includes(k)));
      check(
        (args.workdir ?? ".") === "." &&
          typeof args.command === "string" &&
          /^(?:npm (?:test|run test)|node (?:--test|--version)|pwd|sleep [0-9]{1,2}|printf [A-Za-z0-9._-]+)$/.test(
            args.command,
          ),
      );
      return { path: ".", preview: { command: args.command } };
    }
    if (name === "glob" || name === "grep") {
      const path = !args.path || args.path === "." ? "." : relative(args.path);
      check(typeof args.pattern === "string" && args.pattern.length <= 512);
      for (const mask of [name === "glob" ? args.pattern : args.include]) {
        if (mask !== undefined)
          check(
            typeof mask === "string" &&
              mask.length <= 512 &&
              !mask.startsWith("/") &&
              !mask.includes("..") &&
              !/[\\:\x00-\x1f]/.test(mask),
          );
      }
      check(existsSync(join(view, path)));
      return { path: path + " · " + args.pattern };
    }
    const path = relative(args.file_path);
    const destination = join(root, path);
    check(!excluded.some((dir) => destination === dir || destination.startsWith(dir + "/")));
    check(realpathSync(dirname(join(view, path))) === dirname(join(view, path)));
    const prior = inspect(root, path);
    check((files.get(path) ?? "new") === prior.stamp);
    if (name === "read") {
      check(prior.body !== null);
      return { path };
    }
    check(name === "write" || name === "edit");
    let after;
    if (name === "write") after = textOnly(args.content);
    else {
      const { old_string: old, new_string: replacement, replace_all: all } = args;
      check(prior.body !== null && typeof old === "string" && old && typeof replacement === "string");
      const parts = prior.body.split(old);
      check(parts.length === 2 || (all === true && parts.length > 2));
      after = textOnly(parts.join(replacement));
    }
    check(after !== prior.body);
    const verify = () => check(inspect(root, path).stamp === prior.stamp);
    return {
      path,
      preview: { before: prior.body, after, stamp: prior.body === null ? null : digest(prior.body) },
      verify,
      commit() {
        check(inspect(view, path).body === after);
        verify();
        if (prior.body === null) writeFileSync(prior.target, after, { flag: "wx", mode: 0o600 });
        else {
          const temp = join(dirname(prior.target), "." + randomUUID());
          try {
            writeFileSync(temp, after, { flag: "wx", mode: prior.mode });
            chmodSync(temp, prior.mode);
            verify();
            renameSync(temp, prior.target);
          } finally {
            rmSync(temp, { force: true });
          }
        }
        files.set(path, inspect(root, path).stamp);
      },
    };
  };
}
