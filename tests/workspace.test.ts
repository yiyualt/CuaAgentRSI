import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, linkSync, symlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { accessWorkspace } from "../agent/tools.js";
import { configuration, fromEnv } from "../server/config.js";

test("AC4, AC10 · block aliases, traversal, sensitive files, links and non-text", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "CuaAgentRSI-tools-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "project");
  mkdirSync(root);
  writeFileSync(join(dir, "outside.md"), "not for the model");
  writeFileSync(join(root, "file.md"), "甲".repeat(12000));
  for (const name of [".env", "key.pem", "settings.local.json"]) writeFileSync(join(root, name), "hidden");
  writeFileSync(join(root, "img"), Buffer.of(0, 25));
  linkSync(join(dir, "outside.md"), join(root, "hardlink"));
  symlinkSync(dir, join(root, "outside"));
  const list = accessWorkspace(root, ".", true);
  assert.match(list, /file\.md/);
  assert.doesNotMatch(list, /outside|key\.pem|\.env|settings/);
  const text = accessWorkspace(root, "./file.md", false);
  assert.match(text, /32 KiB/);
  assert.doesNotMatch(text, /�/);
  for (const path of [
    "..",
    "../outside.md",
    "outside/outside.md",
    ".env",
    "img",
    "/etc/hosts",
    "settings.local.json",
    "key.pem",
    "hardlink",
    "missing",
    "a\\..\\b",
    "foo\0",
  ]) {
    assert.throws(() => accessWorkspace(root, path, false), /只允许|无法|仅支持/);
  }
  assert.throws(() => accessWorkspace(root, "outside", true));
  assert.throws(() => configuration(root, join(root, "data")));
});

test("AC1, AC2 · reject bad model configuration and never expose provider credentials", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "CuaAgentRSI-models-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const work = join(dir, "workspace");
  mkdirSync(work);
  const file = join(dir, "models.json");
  const m = { id: "local", name: "Local", model: "demo", baseUrl: "http://127.0.0.1:30000/v1" };
  for (const models of [
    [m, m],
    [{ ...m, apiKeyEnv: "TINY_MISSING_VAR" }],
    [{ ...m, apiKey: "secret" }],
    [{ ...m, baseUrl: "http://example.com/v1" }],
    [{ ...m, baseUrl: "https://user:token@example.com/v1" }],
  ]) {
    writeFileSync(file, JSON.stringify(models));
    const config = configuration(work, join(dir, "data"), file);
    assert.equal(config.models.size, 0);
    assert.ok(config.catalog.notice);
    assert.doesNotMatch(JSON.stringify(config.catalog), /secret|token|TINY_MISSING_VAR/);
  }
});

test("remote HTTP is opt-in for exactly one origin, without exposing it to the browser", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "CuaAgentRSI-http-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workspace = join(dir, "project");
  mkdirSync(workspace);
  const file = join(dir, "models.json");
  const env = { WORKSPACE: workspace, CUA_AGENT_RSI_DATA: join(dir, "data"), CUA_AGENT_RSI_MODELS: file };
  const origin = "http://gateway.example:8080";
  const allowed = { ...env, CUA_AGENT_RSI_HTTP_ORIGIN: origin };
  const select = (baseUrl: string) =>
    writeFileSync(file, JSON.stringify([{ id: "test", name: "Test", model: "demo", baseUrl }]));
  select(origin + "/v1");
  assert.equal(fromEnv(env).models.size, 0);
  const config = fromEnv(allowed);
  assert.equal(config.catalog.defaultModel, "test");
  assert.ok(!JSON.stringify(config.catalog).includes(origin));
  for (const url of [
    "http://gateway.example:8081/v1",
    "http://gateway.example.invalid:8080/v1",
    "http://user:secret@gateway.example:8080/v1",
    origin + "/v1?key=value",
    origin + "/v1#fragment",
  ]) {
    select(url);
    assert.equal(fromEnv(allowed).models.size, 0);
  }
  select("https://other.example/v1");
  assert.equal(fromEnv(env).models.size, 1);
});

test("FE-016 · default to DSH and support explicit Pi rollback in the same workspace", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "CuaAgentRSI-runtime-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { WORKSPACE: join(dir, "project"), CUA_AGENT_RSI_DATA: join(dir, "data") };
  mkdirSync(env.WORKSPACE);
  const current = fromEnv(env);
  assert.equal(current.catalog.defaultRuntime, "dsh");
  assert.equal(configuration(env.WORKSPACE, env.CUA_AGENT_RSI_DATA).catalog.defaultRuntime, "dsh");
  const rollback = fromEnv({ ...env, CUA_AGENT_RSI_DEFAULT_RUNTIME: "pi" });
  assert.equal(rollback.catalog.defaultRuntime, "pi");
  assert.equal(rollback.data, current.data);
  assert.throws(() => fromEnv({ ...env, CUA_AGENT_RSI_DEFAULT_RUNTIME: "unknown" }));
});

test("new settings take priority while existing launch scripts still work", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "CuaAgentRSI-env-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workspace = join(dir, "project");
  mkdirSync(workspace);
  const legacy = {
    WORKSPACE: workspace,
    TINYRSI_DATA: join(dir, "old"),
    TINYRSI_MODELS: join(dir, "models.json"),
  };
  const model = { id: "local", name: "Local", model: "demo", baseUrl: "http://127.0.0.1:30000/v1" };
  writeFileSync(legacy.TINYRSI_MODELS, JSON.stringify([model]));
  const before = fromEnv(legacy);
  assert.equal(before.catalog.defaultModel, "local");
  assert.equal(before.data, configuration(workspace, legacy.TINYRSI_DATA).data);
  const next = join(dir, "new");
  const after = fromEnv({ ...legacy, CUA_AGENT_RSI_DATA: next, CUA_AGENT_RSI_MODELS: "" });
  assert.equal(after.data, configuration(workspace, next).data);
  assert.equal(after.catalog.defaultModel, null);
});
