import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { piVersion, toolNames, type Execute } from "../agent/pi.js";
import {
  busy,
  eventSchema,
  type RunEvent,
  type RunRequest,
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
      event.sessionId !== this.start.sessionId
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
    appendFileSync(this.file, JSON.stringify(event) + "\n", { mode: 0o600 });
    this.accept(event);
  }

  abort() {
    if (this.status === "running") {
      this.append({ type: "run.stopping" });
      this.controller.abort();
    }
    return { status: this.status };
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
    if (busy(run.status)) run.append({ type: "run.finished", status: "interrupted" });
    return run;
  }
}

class Conversation {
  runs: Run[] = [];
  constructor(readonly id: string) {}
  info(): SessionInfo {
    const last = this.runs.at(-1);
    return {
      sessionId: this.id,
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
  private rooms = new Map<string, Conversation>();
  private runs = new Map<string, Run>();
  private readonly dir: string;

  constructor(
    private config: Configuration,
    private execute: Execute,
  ) {
    this.dir = join(config.data, "runs");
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
      const room = this.rooms.get(id) ?? new Conversation(id);
      room.runs.push(run);
      this.rooms.set(id, room);
      this.runs.set(run.id, run);
    }
    for (const room of this.rooms.values()) room.runs.sort((a, b) => a.start.at.localeCompare(b.start.at));
  }

  create() {
    const room = new Conversation(randomUUID());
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
    if (!this.config.models.size) throw new ApiFailure(503, "not_configured", "请先配置模型。");
    const model = this.config.models.get(request.modelId);
    if (!model) throw new ApiFailure(400, "unknown_model", "选择的模型不可用。");

    const runId = randomUUID();
    const start: Start = {
      type: "run.started",
      seq: 1,
      at: new Date().toISOString(),
      sessionId,
      runId,
      ...request,
      model: model.model,
      piVersion,
      tools: toolNames,
    };
    const run = new Run(join(this.dir, runId + ".jsonl"), start);
    // No await between the busy check and publishing the new active run.
    run.persist(start);
    room.runs.push(run);
    this.runs.set(runId, run);
    const signal = run.controller.signal;
    run.done = this.execute({
      sessionId,
      model,
      text: request.text,
      signal,
      emit: (event) => {
        if (!signal.aborted) run.append(event);
      },
    }).then(
      () => {
        run.append({ type: "run.finished", status: signal.aborted ? "cancelled" : "completed" });
      },
      () => {
        run.append(
          signal.aborted
            ? { type: "run.finished", status: "cancelled" }
            : {
                type: "run.finished",
                status: "failed",
                error: "未能完成回答。请检查模型服务、上下文长度或本地会话文件后重试。",
              },
        );
      },
    );
    return runId;
  }

  async close() {
    const pending = [...this.runs.values()].filter((run) => busy(run.status));
    for (const run of pending) {
      run.append({ type: "run.finished", status: "interrupted" });
      run.controller.abort();
    }
    await Promise.all(pending.map((run) => run.done));
  }
}
