import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  mkdtempSync,
  copyFileSync,
  rmSync,
  renameSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { pathToFileURL } from "node:url";
import { root, validate } from "../scripts/source.mjs";
function put(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
}
const read = (f) => readFileSync(f, "utf8");
function git(cwd, ...args) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.org",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
async function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "01Source-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, "app"),
    log = join(app, "steps"),
    pin = join(app, "dsh.lock.json");
  put(join(app, "scripts/source.mjs"), read(join(root, "scripts/source.mjs")));
  copyFileSync(join(root, "package.json"), join(app, "package.json"));
  put(join(app, "node_modules/pnpm/package.json"), JSON.stringify({ version: "11.28.5" }));
  put(
    join(app, "node_modules/pnpm/bin/pnpm.cjs"),
    `
    const fs=require("fs"),path=require("path");
    const root=path.resolve("../..");
    const step=process.argv[2];
    if(process.env.TEST_SECRET)process.exit(8);
    fs.appendFileSync(root+"/steps",step+" ");
    if(fs.existsSync(root+"/fail-"+step)) process.exit(1);
    if(step==="install" && process.argv[3]!=="--frozen-lockfile")process.exit(4);
    function put(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value)}
    put("node_modules/tsx/esm.js","// loader");
    put("node_modules/.modules.yaml","ok");
    if(step==="run"){
      const version=fs.readFileSync("apps/cli/src/bin.ts","utf8");
      for(const path of ["packages/bundle/web-app/lib/index.js","packages/sandbox/sandbox-local/lib/index.js","packages/client/ui-chat/lib/client.js","packages/client/ui-approval/lib/client.js","apps/web/dist/assets/app.js","packages/client/ui-plugin-manager/lib/client.js","packages/computer-use/cua/lib/client.js","packages/computer-use/cua/lib/index.js","packages/computer-use/cua/lib/runtime-group.js","packages/computer-use/cua-macos/lib/index.js"]) put(path,version);
      put("apps/web/dist/index.html",'<script src="./assets/app.js"></script>');
    }`,
  );
  const remotes = new Map();
  function upstream(id) {
    const path = join(dir, id);
    mkdirSync(path);
    git(path, "init", "-q");
    put(join(path, ".gitignore"), "node_modules/\nlib/\ndist/\n");
    put(join(path, "package.json"), JSON.stringify({ packageManager: "pnpm@11.28.5" }));
    put(join(path, "pnpm-lock.yaml"), id);
    put(join(path, "tsconfig.json"), "{}");
    put(join(path, "apps/cli/src/bin.ts"), id);
    git(path, "add", ".");
    git(path, "commit", "-qm", id);
    const repository = "https://example.org/" + id + ".git";
    remotes.set(repository, path);
    return { repository, commit: git(path, "rev-parse", "HEAD") };
  }
  const A = upstream("official"),
    B = upstream("fork");
  const module = await import(pathToFileURL(join(app, "scripts/source.mjs")));
  const { source, vendor } = module;
  const release = module.lock();
  t.after(() => release());
  const set = (target) => put(pin, JSON.stringify(target));
  set(A);
  const fetch = async (argv, cwd) => {
    const url = git(cwd, "remote", "get-url", "origin");
    git(cwd, "fetch", "--depth=1", remotes.get(url), argv.at(-1));
  };
  const prepare = (sync = false, download = fetch) =>
    module.prepare(sync, new AbortController().signal, download);
  return {
    app,
    log,
    pin,
    source,
    vendor,
    prepare,
    set,
    A,
    B,
    lock: module.lock,
    asset: join(source, "apps/web/dist/assets/app.js"),
  };
}
test("只接受完整提交与无凭据的 HTTPS 仓库", () => {
  const pin = JSON.parse(read(join(root, "dsh.lock.json")));
  validate(pin);
  for (const repository of [
    "http://example.com/a",
    "https://user:pass@host/repo",
    "file:///tmp/a",
    "https://host/a/../b",
  ])
    assert.throws(() => validate({ ...pin, repository }));
  for (const commit of ["main", "0".repeat(39), "--help"]) assert.throws(() => validate({ ...pin, commit }));
});
test("断网、无效提交、安装失败和中断后重试，有效缓存不下载不构建", async (t) => {
  const { app, log, source, asset, prepare, set, A, lock } = await fixture(t);
  assert.throws(lock, /已有实例/);
  const offline = async () => {
    throw Error("offline");
  };
  await assert.rejects(prepare(false, offline), /offline/);
  set({ ...A, commit: "0".repeat(40) });
  await assert.rejects(prepare());
  assert.ok(!existsSync(source));
  set(A);
  for (const step of ["install", "run"]) {
    const file = join(app, "fail-" + step);
    put(file, "1");
    await assert.rejects(prepare(), /失败/);
    assert.ok(!existsSync(join(source, ".git/cua-build.json")));
    rmSync(file);
  }
  await prepare(false, offline);
  const history = read(log);
  await prepare(false, offline);
  assert.equal(read(log), history);
  rmSync(asset);
  await prepare(false, offline);
  assert.equal(read(asset), "official");
  const file = join(source, ".git/cua-build.json");
  put(file, JSON.stringify({ ...JSON.parse(read(file)), node: "changed" }));
  await prepare(false, offline);
  assert.equal(read(log), history + "install run install run ");
});
test("显式同步失败恢复旧版，中断后恢复，A → B → A", async (t) => {
  const { app, vendor, source, asset, prepare, set, A, B } = await fixture(t);
  await prepare();
  set(B);
  await assert.rejects(prepare(), /dsh:sync/);
  const fail = join(app, "fail-run");
  put(fail, "1");
  await assert.rejects(prepare(true), /失败/);
  rmSync(fail);
  assert.equal(read(asset), "official");
  assert.equal(git(source, "rev-parse", "HEAD"), A.commit);
  const backup = "backup-00000000-0000-0000-0000-000000000000";
  put(join(vendor, "sync.json"), JSON.stringify({ before: A, after: B, backup }));
  renameSync(source, join(vendor, backup));
  await assert.rejects(prepare(), /dsh:sync/);
  assert.equal(read(asset), "official");
  await prepare(true);
  assert.equal(read(asset), "fork");
  assert.equal(git(source, "rev-parse", "HEAD"), B.commit);
  set(A);
  await prepare(true);
  assert.equal(read(asset), "official");
  assert.equal(git(source, "rev-parse", "HEAD"), A.commit);
});
test("来源不明、链接、工作区修改与远端变更均保留原样", async (t) => {
  const { app, source, prepare, set, B } = await fixture(t);
  symlinkSync(app, source);
  await assert.rejects(prepare(), /链接/);
  rmSync(source);
  const note = join(source, "notes");
  put(note, "mine");
  await assert.rejects(prepare());
  assert.equal(read(note), "mine");
  renameSync(source, join(app, "old"));
  await prepare();
  set(B);
  put(note, "mine");
  await assert.rejects(prepare(true));
  assert.equal(read(note), "mine");
  rmSync(note);
  const cli = join(source, "apps/cli/src/bin.ts");
  put(cli, "changed");
  await assert.rejects(prepare(true));
  assert.equal(read(cli), "changed");
  put(cli, "official");
  git(source, "remote", "set-url", "origin", B.repository);
  await assert.rejects(prepare(true));
  assert.equal(git(source, "remote", "get-url", "origin"), B.repository);
});
