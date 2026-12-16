import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  linkSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { execute } from "../agent/dsh/execute.mjs";
import { names } from "../agent/dsh/bridge.mjs";

const read = ["read", { file_path: "README.md" }],
  edit = ["edit", { file_path: "README.md", old_string: "bad", new_string: "good" }];
const write = ["write", { file_path: "draft.md", content: "created\n" }];
const bash = (command) => ["bash", { command, description: "test" }];
const mac = process.platform === "darwin";
const secret = "private-sample-" + randomUUID();
async function sample(t) {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "CuaAgentRSI-native-")));
  const root = join(data, "project");
  mkdirSync(root);
  const file = join(root, "README.md");
  const marker = randomUUID();
  writeFileSync(file, "bad " + marker);
  writeFileSync(join(data, "outside.txt"), secret);
  for (const name of ["config.local.json", ".env", "secret.key"]) writeFileSync(join(root, name), secret);
  linkSync(join(data, "outside.txt"), join(root, "hard.txt"));
  symlinkSync(join(data, "outside.txt"), join(root, "link.txt"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node verify.js" } }));
  writeFileSync(
    join(root, "verify.js"),
    [
      "const fs=require('node:fs');",
      "if (process.env.CUA_MODEL||process.env.CUA_TOKEN||process.env.TEST_DSH_KEY)process.exit(21);",
      "try{fs.statSync('../policy.yml');process.exit(26)}catch{}",
      "for(const p of ['../policy.yml','link.txt','hard.txt','.env','config.local.json','secret.key']) {",
      "try {fs.readFileSync(p);process.exit(22)}catch{}}",
      "try{fs.writeFileSync('unexpected','bad');process.exit(23)}catch{}",
      "fs.writeFileSync(process.env.TMPDIR+'/once','ok',{flag:'wx'});",
      "require('node:net').connect(9,'127.0.0.1').on('connect',()=>process.exit(24))",
      ".on('error',e=>{if(!['EPERM','EACCES'].includes(e.code))process.exit(25);console.log('CHECK_OK')})",
    ].join("\n"),
  );
  const requests = [],
    scripts = new Map();
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const script = scripts.get(body.model);
    assert.deepEqual(body.tools.map((t) => t.function.name).sort(), names);
    assert.equal(body.max_tokens, 2048);
    assert.equal(req.headers.authorization, "Bearer " + secret);
    if (script.error) {
      res.writeHead(401);
      res.end(secret);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (delta, finish_reason = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "mock",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    send({ role: "assistant" });
    const batch = script.calls.shift();
    if (batch) {
      const items = Array.isArray(batch[0]) ? batch : [batch];
      send({
        tool_calls: items.map(([name, args], index) => ({
          index,
          id: "call_" + randomUUID(),
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        })),
      });
    } else {
      send({ reasoning_content: "never-render-this" });
      send({ content: "first" });
      await delay(script.wait ?? 80);
      send({ content: "-last" });
    }
    send({}, batch ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  process.env.TEST_DSH_KEY = secret;
  t.after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(data, { recursive: true, force: true });
    delete process.env.TEST_DSH_KEY;
  });
  function run(calls = [], overrides = {}) {
    const sessionId = overrides.sessionId ?? randomUUID(),
      modelId = randomUUID();
    scripts.set(modelId, { calls, ...overrides });
    const model = {
      model: modelId,
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      contextWindow: 32768,
      maxTokens: 2048,
      apiKeyEnv: "TEST_DSH_KEY",
    };
    const events = [],
      probes = [],
      approvals = [];
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    const done = execute({
      data,
      root,
      sessionId,
      model,
      text: "sample",
      signal,
      resume: !!overrides.sessionId,
      emit: (e) => events.push({ ...e, time: Date.now() }),
      observe: (e) => probes.push(e),
      approve: async (p) => {
        approvals.push(p);
        return overrides.approve?.(p, signal) ?? "reject";
      },
    });
    done.catch(() => {});
    return { done, events, probes, approvals, controller, sessionId, modelId, signal };
  }
  return {
    run,
    requests,
    marker,
    file,
    root,
    scripts,
    data,
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
  };
}

test("native tools, isolated project, real deltas and resume on a different model", async (t) => {
  const f = await sample(t);
  const flow = f.run(
    [
      ["glob", { pattern: "**/*" }],
      ["grep", { pattern: "bad" }],
      read,
      write,
      edit,
      ...(mac ? [bash("npm test")] : []),
    ],
    {
      wait: 250,
      approve(p) {
        if (p.name === "write") assert.equal(existsSync(join(f.root, "draft.md")), false);
        if (p.name === "edit") assert.equal(readFileSync(f.file, "utf8"), p.before);
        return "allow-once";
      },
    },
  );
  await flow.done;
  const results = flow.events.filter((e) => e.type === "tool.finished");
  assert.equal(results.length, mac ? 6 : 5);
  for (const result of results) assert.ok(result.ok, JSON.stringify(result));
  assert.ok(JSON.stringify(results).includes(f.marker));
  if (mac) {
    assert.equal(results.at(-1).exitCode, 0);
    assert.match(results.at(-1).summary, /CHECK_OK/);
  }
  assert.equal(readFileSync(f.file, "utf8"), "good " + f.marker);
  assert.equal(readFileSync(join(f.root, "draft.md"), "utf8"), "created\n");
  assert.ok(flow.events.at(-1).time - flow.events.find((e) => e.type === "text.delta").time >= 180);
  assert.doesNotMatch(JSON.stringify(flow.events), /never-render-this/);
  assert.ok(!JSON.stringify([flow.events, f.requests]).includes(secret));
  const next = f.run([], { sessionId: flow.sessionId });
  await next.done;
  assert.equal(f.requests.at(-1).model, next.modelId);
  assert.match(JSON.stringify(f.requests.at(-1)), /first-last/);
  assert.throws(() => process.kill(flow.probes[0].pid, 0));
});

test("disallowed paths, stale edits, rejection, cancellation and multiple calls", async (t) => {
  const f = await sample(t);
  const denied = ["../outside.txt", "link.txt", "hard.txt", ".env", "config.local.json", "secret.key"].map(
    (file_path) => ["read", { file_path }],
  );
  const flow = f.run(
    [
      ...denied,
      ["glob", { pattern: "../*" }],
      ["grep", { pattern: "private", path: ".." }],
      bash("cat ../outside.txt"),
      read,
      [write, edit],
      ...(mac ? [bash("npm test")] : []),
    ],
    {
      approve(p) {
        if (p.name === "edit") {
          writeFileSync(f.file, "changed");
          return "allow-once";
        }
        return p.name === "bash" ? "cancelled" : "reject";
      },
    },
  );
  await flow.done;
  assert.equal(flow.approvals.length, mac ? 3 : 2);
  assert.deepEqual(
    flow.events.filter((e) => e.type === "tool.started").map((e) => e.name),
    ["read"],
  );
  assert.equal(readFileSync(f.file, "utf8"), "changed");
  assert.ok(!existsSync(join(f.root, "draft.md")));
  assert.ok(!JSON.stringify([f.requests, flow.events]).includes(secret));
});

test("provider failure has no fallback and no raw error in events", async (t) => {
  const f = await sample(t);
  const flow = f.run([], { error: true });
  await assert.rejects(flow.done);
  assert.equal(f.requests.length, 1);
  assert.ok(!JSON.stringify(flow.events).includes(secret));
});

for (const phase of ["delta", "approval", ...(mac ? ["command"] : [])]) {
  test("stop only one session during " + phase, { timeout: 30000 }, async (t) => {
    const f = await sample(t);
    const flow = f.run(phase === "delta" ? [] : [phase === "approval" ? write : bash("sleep 43")], {
      wait: 1800,
      approve: (_, signal) =>
        phase === "command"
          ? "allow-once"
          : new Promise((resolve) => signal.addEventListener("abort", () => resolve("cancelled"))),
    });
    const other = f.run();
    let commandPid;
    const children = () =>
      execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
        .split("\n")
        .some((l) => {
          if (!l.trim().match(new RegExp("^\\d+\\s+" + flow.probes[0]?.pid + "\\s+(?:/bin/)?sleep 43$")))
            return false;
          commandPid = Number(l.trim().split(/\s+/)[0]);
          return true;
        });
    while (
      !(phase === "delta"
        ? flow.events.some((e) => e.type === "text.delta")
        : phase === "approval"
          ? flow.approvals.length
          : children())
    ) {
      await Promise.race([
        delay(50),
        flow.done.then(() => {
          throw Error("phase not reached");
        }),
      ]);
    }
    flow.controller.abort();
    await assert.rejects(flow.done);
    await other.done;
    if (phase === "command") {
      assert.ok(commandPid);
      assert.throws(() => process.kill(commandPid, 0));
    }
    assert.throws(() => process.kill(flow.probes[0].pid, 0));
    assert.ok(!existsSync(join(f.root, "draft.md")));
    const after = f.run([], { sessionId: flow.sessionId });
    await after.done;
    assert.equal(after.approvals.length, 0);
    assert.equal(after.events.filter((e) => e.type === "tool.started").length, 0);
  });
}

test(
  "crash the host after native write, recover without rerunning the write",
  { timeout: 25000 },
  async (t) => {
    const f = await sample(t),
      sessionId = randomUUID(),
      modelId = randomUUID();
    f.scripts.set(modelId, { calls: [write], wait: 1200 });
    const options = {
      root: f.root,
      data: f.data,
      sessionId,
      text: "write once",
      model: {
        model: modelId,
        baseUrl: f.baseUrl,
        contextWindow: 32768,
        maxTokens: 2048,
        apiKeyEnv: "TEST_DSH_KEY",
      },
    };
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
    import {execute} from "${new URL("../agent/dsh/execute.mjs", import.meta.url)}";
    await execute({...JSON.parse(process.argv[1]),signal:AbortSignal.timeout(15000),
      emit:e=>process.send(e),observe:e=>process.send(e),approve:async()=>"allow-once"});
  `,
        JSON.stringify(options),
      ],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    t.after(() => {
      if (child.exitCode === null && !child.killed) child.kill();
    });
    let runtime;
    await new Promise((resolve, reject) => {
      child.on("message", (m) => {
        if (m.pid) runtime = m.pid;
        if (m.type === "tool.finished" && m.ok) resolve();
      });
      child.once("exit", () => reject(Error("host exited before write")));
    });
    child.kill("SIGKILL");
    await once(child, "exit");
    const file = join(f.root, "draft.md");
    assert.equal(readFileSync(file, "utf8"), "created\n");
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(runtime, 0);
      } catch {
        break;
      }
      await delay(50);
    }
    assert.throws(() => process.kill(runtime, 0));
    const after = f.run([], { sessionId });
    await after.done;
    assert.equal(after.approvals.length, 0);
    assert.equal(after.events.filter((e) => e.type === "tool.started").length, 0);
    assert.equal(readFileSync(file, "utf8"), "created\n");
  },
);
