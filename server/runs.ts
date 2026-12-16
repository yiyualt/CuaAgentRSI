import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { dshExecutor, runtime, type Execute } from "../agent/runtime.js";
import { Approvals } from "./approvals.js";
import {
  busy,
  eventSchema,
  type RunEvent,
  type RunRequest,
  type RuntimeId,
  type SessionInfo,
  type Start,
  type Status,
  type Update,
} from "../shared/protocol.js";
import type { Configuration } from "./config.js";

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class Run {
  readonly listeners = new Set<(event: RunEvent) => void>();
  readonly controller = new AbortController();
  readonly approvals = new Approvals((event) => this.append(event));
  interrupted = false;
  status: Status = "running";
  readonly events: RunEvent[] = [];
  done?: Promise<void>;

  constructor(
    readonly file: string,
    readonly start: Start,
  ) {}
  get id() {
    return this.start.runId;
  }

  accept(event: RunEvent) {
    if (
      !busy(this.status) ||
      event.seq !== this.events.length + 1 ||
      event.runId !== this.id ||
      event.sessionId !== this.start.sessionId ||
      (event.type === "run.started" && this.events.length > 0)
    ) {
      throw new Error("执行记录不连续");
    }
    if (event.type === "run.stopping") this.status = "stopping";
    if (event.type === "run.finished") this.status = event.status;
    this.events.push(event);
    for (const listener of this.listeners) listener(event);
  }

  append(update: Update) {
    if (!busy(this.status)) return;
    this.persist({
      ...update,
      runId: this.id,
      sessionId: this.start.sessionId,
      seq: this.events.length + 1,
      at: new Date().toISOString(),
    });
  }

  persist(event: RunEvent) {
    appendFileSync(this.file, JSON.stringify(event) + "\n", {
      mode: 0o600,
      flush: event.type === "approval.resolved" || event.type === "tool.started",
    });
    this.accept(event);
  }

  abort() {
    if (this.status === "running") {
      this.append({ type: "run.stopping" });
      this.approvals.close();
      this.controller.abort();
    }
    return { status: this.status };
  }

  finish(status: "completed" | "failed" | "cancelled" | "interrupted", error?: string) {
    this.approvals.close();
    const unresolved = new Set<string>();
    const uncertain = new Set<string>();
    for (const e of this.events) {
      if (e.type === "approval.requested") unresolved.add(e.approvalId);
      if (e.type === "approval.resolved") unresolved.delete(e.approvalId);
      if (e.type === "tool.started" && ["write", "edit", "bash"].includes(e.name)) uncertain.add(e.callId);
      if (e.type === "tool.finished") uncertain.delete(e.callId);
    }
    for (const e of this.events) {
      if (e.type === "approval.requested" && unresolved.has(e.approvalId)) {
        const { callId, name, path, approvalId } = e;
        this.append({ type: "approval.resolved", callId, name, path, approvalId, decision: "cancelled" });
      }
    }
    if (uncertain.size) error = (error ?? "") + "操作结果待核对，请检查文件或命令执行结果。";
    this.append({ type: "run.finished", status, error });
  }

  static load(file: string) {
    const raw = readFileSync(file);
    const end = raw.lastIndexOf(10) + 1;
    const events = raw
      .subarray(0, end)
      .toString()
      .trim()
      .split("\n")
      .map((line) => eventSchema.parse(JSON.parse(line)));
    const start = events[0];
    if (start.type !== "run.started") throw new Error("执行记录缺少开始事件");
    const run = new Run(file, start);
    for (const event of events) run.accept(event);
    // A process may have exited part way through the last JSONL write.
    if (end < raw.length) truncateSync(file, end);
    if (busy(run.status)) run.finish("interrupted");
    return run;
  }
}

class Conversation {
  runs: Run[] = [];
  blocked = false;
  constructor(
    readonly id: string,
    readonly runtime: RuntimeId,
  ) {}
  info(): SessionInfo {
    const last = this.runs.at(-1);
    return {
      sessionId: this.id,
      runtime: this.runtime,
      title: this.runs[0]?.start.text.slice(0, 60) || "新会话",
      updatedAt: last?.events.at(-1)?.at ?? "",
      modelId: last?.start.modelId ?? null,
      activeRunId: last && busy(last.status) ? last.id : null,
    };
  }
  details() {
    return { ...this.info(), runs: this.runs.map((r) => ({ runId: r.id, status: r.status })) };
  }
}

export class Conversations {
  private readonly dsh: Execute;
  private rooms = new Map<string, Conversation>();
  private runs = new Map<string, Run>();
  private readonly dir: string;

  constructor(
    private config: Configuration,
    private execute: Execute,
  ) {
    this.dir = join(config.data, "runs");
    this.dsh = dshExecutor(config.root, config.data);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const filename of readdirSync(this.dir).filter((f) => f.endsWith(".jsonl"))) {
      let run: Run;
      try {
        run = Run.load(join(this.dir, filename));
      } catch (error) {
        if (error instanceof Error && "code" in error) throw error;
        // Do not overwrite malformed history or log the contents of a private event.
        config.catalog.notice = "部分执行记录损坏。已保留原文件，请检查本机数据目录。";
        continue;
      }
      const id = run.start.sessionId;
      const room = this.rooms.get(id) ?? new Conversation(id, run.start.runtime.id);
      if (room.runtime !== run.start.runtime.id || this.runs.has(run.id)) room.blocked = true;
      room.runs.push(run);
      this.rooms.set(id, room);
      this.runs.set(run.id, run);
    }
    for (const room of this.rooms.values()) room.runs.sort((a, b) => a.start.at.localeCompare(b.start.at));
  }

  create() {
    const room = new Conversation(randomUUID(), this.config.catalog.defaultRuntime);
    this.rooms.set(room.id, room);
    return room.info();
  }

  list() {
    return [...this.rooms.values()]
      .filter((c) => c.runs.length)
      .map((c) => c.info())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  session(id: string) {
    const room = this.rooms.get(id);
    if (!room) throw new ApiFailure(404, "unknown_session", "找不到该会话，请重新选择。");
    return room;
  }

  run(id: string) {
    const run = this.runs.get(id);
    if (!run) throw new ApiFailure(404, "unknown_run", "找不到该执行记录。");
    return run;
  }

  submit(sessionId: string, request: RunRequest) {
    const room = this.session(sessionId);
    const previous = room.runs.find((r) => r.start.requestId === request.requestId);
    if (previous) {
      if (previous.start.text === request.text && previous.start.modelId === request.modelId)
        return previous.id;
      throw new ApiFailure(409, "request_conflict", "请求编号已被使用。");
    }
    if (room.info().activeRunId) throw new ApiFailure(409, "busy", "该会话正在执行任务。");
    if (room.blocked)
      throw new ApiFailure(409, "runtime_conflict", "运行时记录冲突或清理未完成，已暂停此会话。");
    if (!this.config.models.size) throw new ApiFailure(503, "not_configured", "请先配置模型。");
    const model = this.config.models.get(request.modelId);
    if (!model) throw new ApiFailure(400, "unknown_model", "选择的模型不可用。");

    const runId = randomUUID();
    const selected = runtime(room.runtime);
    if (!selected.available)
      throw new ApiFailure(
        503,
        "runtime_unavailable",
        "DSH 运行时不可用，请检查 Node 版本并按锁文件安装依赖。",
      );
    const start: Start = {
      type: "run.started",
      seq: 1,
      at: new Date().toISOString(),
      sessionId,
      runId,
      ...request,
      model: model.model,
      schemaVersion: 2,
      runtime: { id: selected.id, version: selected.version },
      policyVersion: selected.policyVersion,
      tools: selected.tools,
    };
    const run = new Run(join(this.dir, runId + ".jsonl"), start);
    // No await between the busy check and publishing the new active run.
    run.persist(start);
    room.runs.push(run);
    this.runs.set(runId, run);
    const signal = run.controller.signal;
    const execute = room.runtime === "dsh" ? this.dsh : this.execute;
    run.done = execute({
      sessionId,
      resume: room.runs.length > 1,
      approve: (preview, verify) => run.approvals.request(preview, verify),
      model,
      text: request.text,
      signal,
      emit: (event) => {
        if (!signal.aborted) run.append(event);
      },
    }).then(
      () => {
        run.finish(run.interrupted ? "interrupted" : signal.aborted ? "cancelled" : "completed");
      },
      (error: unknown) => {
        if (error instanceof Error && error.cause === "runtime_cleanup") {
          room.blocked = true;
          return run.finish("failed", "运行时清理失败，已暂停该会话。");
        }
        if (signal.aborted) return run.finish(run.interrupted ? "interrupted" : "cancelled");
        run.finish(
          "failed",
          room.runtime === "dsh"
            ? "DSH 执行失败。请检查 Node 版本、模型服务、工作目录或会话映射。"
            : "未能完成回答。请检查模型服务、上下文长度或本地会话文件后重试。",
        );
      },
    );
    return runId;
  }

  async close() {
    const pending = [...this.runs.values()].filter((run) => busy(run.status));
    for (const run of pending) {
      run.interrupted = true;
      run.abort();
    }
    await Promise.all(pending.map((run) => run.done));
  }
}
