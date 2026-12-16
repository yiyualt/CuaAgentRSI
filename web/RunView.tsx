import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronRight,
  Clock3,
  Copy,
  FileText,
  FolderOpen,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import { ApprovalCard, type Approval } from "./Approval.js";
import { busy, eventSchema, type RunEvent, type Status, type Start } from "../shared/protocol.js";

const labels: Record<Status, string> = {
  running: "执行中",
  stopping: "正在停止",
  cancelled: "已停止",
  interrupted: "服务中断",
  completed: "已完成",
  failed: "执行失败",
};
type Tool = Extract<RunEvent, { type: "tool.started" | "tool.requested" }> & {
  approval?: Approval;
  result?: Extract<RunEvent, { type: "tool.finished" }>;
};
type Part = Tool | { type: "text"; messageId: string; text: string };
type View = { start?: Start; parts: Part[]; status: Status; end?: string; error?: string };

function reduceEvent(view: View, event: RunEvent): View {
  switch (event.type) {
    case "run.started":
      return { ...view, start: event };
    case "run.stopping":
      return { ...view, status: "stopping" };
    case "run.finished":
      return { ...view, status: event.status, end: event.at, error: event.error };
    case "tool.requested":
      return { ...view, parts: [...view.parts, event] };
    case "tool.started":
      if (!view.parts.some((p) => p.type === "tool.requested" && p.callId === event.callId))
        return { ...view, parts: [...view.parts, event] };
      return {
        ...view,
        parts: view.parts.map((p) =>
          p.type === "tool.requested" && p.callId === event.callId ? { ...p, ...event } : p,
        ),
      };
    case "approval.requested":
      return {
        ...view,
        parts: view.parts.map((p) =>
          p.type !== "text" && p.callId === event.callId ? { ...p, approval: event } : p,
        ),
      };
    case "approval.resolved":
      return {
        ...view,
        parts: view.parts.map((p) =>
          p.type !== "text" && p.approval?.approvalId === event.approvalId
            ? { ...p, approval: { ...p.approval, decision: event.decision } }
            : p,
        ),
      };
    case "tool.finished":
      return {
        ...view,
        parts: view.parts.map((p) =>
          p.type !== "text" && p.callId === event.callId && !p.result ? { ...p, result: event } : p,
        ),
      };
    default: {
      const parts = view.parts.slice();
      const index = parts.findIndex((p) => p.type === "text" && p.messageId === event.messageId);
      const prev = parts[index];
      const text = event.type === "text.delta" && prev?.type === "text" ? prev.text + event.text : event.text;
      parts[index < 0 ? parts.length : index] = { type: "text", messageId: event.messageId, text };
      return { ...view, parts };
    }
  }
}

const toolLabels: Record<string, string> = {
  read_text: "读取文件",
  list_workspace: "查看目录",
  glob: "查找文件",
  grep: "检索内容",
  read: "读取文件",
  write: "写入文件",
  edit: "编辑文件",
  bash: "运行命令",
};
function ToolCard({ part, active }: { part: Tool; active: boolean }) {
  const read = ["read_text", "read"].includes(part.name);
  return (
    <>
      {part.approval && <ApprovalCard item={part.approval} active={active} />}
      {(!part.approval || part.approval.decision || part.result) && (
        <details className="tool">
          <summary>
            {read ? <FileText /> : <FolderOpen />}
            <span>{toolLabels[part.name] ?? part.name}</span>
            <code>{part.type === "tool.started" ? part.path : part.result ? "未执行" : "待执行"}</code>
            {part.result ? (
              part.result.ok ? (
                <Check className="success" />
              ) : (
                <AlertCircle className="danger" />
              )
            ) : active ? (
              <LoaderCircle className="spin" />
            ) : (
              "已中断"
            )}
            <ChevronRight className="chev" />
          </summary>
          {part.result && (
            <>
              <small>
                {part.name} ·{" "}
                {part.type === "tool.requested" ? "未执行" : part.result.ok ? "已完成" : "调用失败"} ·{" "}
                {Math.round(part.result.durationMs)} ms
                {typeof part.result.exitCode === "number" && " · 退出码 " + part.result.exitCode}
              </small>
              <pre>{part.result.summary}</pre>
            </>
          )}
        </details>
      )}
    </>
  );
}

const clock = (s: string) => new Date(s).toLocaleString("zh-CN", { hour12: false });
export function RunView({
  sessionId,
  runId,
  status,
  onEnd,
  retry,
  canSend,
}: {
  sessionId: string;
  runId: string;
  status: Status;
  onEnd: (id: string) => void;
  retry: (text: string) => void;
  canSend: boolean;
}) {
  const [view, setView] = useState<View>({ parts: [], status });
  const [disconnected, setDisconnected] = useState(false);
  const [copied, setCopied] = useState(false);
  const initial = useRef(status);
  useEffect(() => {
    let seq = 0;
    let stopped = false;
    let source: EventSource;
    let retryTimer: number;
    function listen() {
      source = new EventSource(`/api/runs/${runId}/events?after=${seq}`);
      function reconnect() {
        source.close();
        if (stopped) return;
        setDisconnected(true);
        retryTimer = window.setTimeout(listen, 1800);
      }
      source.onerror = reconnect;
      source.onmessage = ({ data }) => {
        const parsed = eventSchema.safeParse(JSON.parse(data));
        if (!parsed.success) return reconnect();
        const e = parsed.data;
        if (stopped || e.sessionId !== sessionId || e.runId !== runId || e.seq <= seq) return;
        if (e.seq !== seq + 1) return reconnect();
        seq = e.seq;
        setDisconnected(false);
        setView((prev) => reduceEvent(prev, e));
        if (e.type === "run.finished") {
          stopped = true;
          source.close();
          if (busy(initial.current)) onEnd(runId);
        }
      };
    }
    listen();
    return () => {
      stopped = true;
      source.close();
      clearTimeout(retryTimer);
    };
  }, [runId, sessionId, onEnd]);
  const { start, parts, end, error } = view;
  const active = busy(view.status);
  const answer = parts
    .map((p) => (p.type === "text" ? p.text : ""))
    .filter(Boolean)
    .join("\n\n");
  if (!start) return <p className="subtle">{disconnected ? "连接中断，正在重连…" : "正在读取消息…"}</p>;
  return (
    <article className="exchange">
      <div className="user-message">{start.text}</div>
      <div className="assistant-label">
        <img width="25" height="25" src="/mark.svg" alt="" />
        CuaAgentRSI
        <span>
          {start.runtime.id === "pi" ? "Pi" : "DSH"} {start.runtime.version} · {start.modelId}
        </span>
      </div>
      <div className="response">
        {parts.map((part) =>
          part.type === "text" ? (
            <div className="answer" key={"message-" + part.messageId}>
              <Markdown
                remarkPlugins={[gfm]}
                components={{
                  img: ({ alt }) => <span>{alt}</span>,
                  a: ({ href, children }) =>
                    /^https?:\/\//i.test(href || "") ? (
                      <a href={href} target="_blank" rel="noreferrer">
                        {children}
                      </a>
                    ) : (
                      <span>{children}</span>
                    ),
                }}
              >
                {part.text}
              </Markdown>
            </div>
          ) : (
            <ToolCard key={"call-" + part.seq} part={part} active={active} />
          ),
        )}
        {disconnected && <p role="status">连接中断，正在重连…</p>}
        {error && (
          <p className="danger" role="alert">
            {error}
          </p>
        )}
        <div className="meta">
          <span className={view.status === "failed" ? "danger" : ""}>
            {active && <LoaderCircle className="spin" />}
            {labels[view.status]}
          </span>
          {end && <span>{((Date.parse(end) - Date.parse(start.at)) / 1000).toFixed(1)} s</span>}
          {answer && !active && (
            <button
              title={copied ? "已复制" : "复制回答"}
              onClick={async () => {
                await navigator.clipboard.writeText(answer);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
            >
              {copied ? <Check /> : <Copy />}
            </button>
          )}
          {!active && view.status !== "completed" && (
            <button disabled={!canSend} onClick={() => retry(start.text)}>
              <RotateCcw />
              重试
            </button>
          )}
        </div>
        <details className="trace">
          <summary>
            <Clock3 />
            执行记录
            <ChevronRight className="chev" />
          </summary>
          <dl>
            <dt>模型</dt>
            <dd>{start.model}</dd>
            <dt>Agent</dt>
            <dd>
              {start.runtime.id === "pi" ? "Pi" : "DSH"} {start.runtime.version}
            </dd>
            <dt>权限</dt>
            <dd>{start.tools.join(" · ")}</dd>
            <dt>开始</dt>
            <dd>{clock(start.at)}</dd>
            <dt>结束</dt>
            <dd>{end ? clock(end) : labels[view.status]}</dd>
            <dt>执行 ID</dt>
            <dd>{runId}</dd>
          </dl>
        </details>
      </div>
    </article>
  );
}
