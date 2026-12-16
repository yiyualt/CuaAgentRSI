import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { choice, preview, type RunEvent } from "../shared/protocol.js";
import { api } from "./api.js";

export type Approval = Extract<RunEvent, { type: "approval.requested" }> & {
  decision?: Extract<RunEvent, { type: "approval.resolved" }>["decision"];
};

const labels = {
  "allow-once": "已允许一次",
  reject: "已拒绝",
  cancelled: "已取消",
  expired: "已过期",
  stale: "原文件已变化，授权失效",
};

function lines(text: string, prefix: string) {
  return text
    .split("\n")
    .map((line) => prefix + " " + line.replaceAll("\r", "␍"))
    .join("\n");
}

export function ApprovalCard({ item, active }: { item: Approval; active: boolean }) {
  const [content, setContent] = useState<z.infer<typeof preview>>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [reload, setReload] = useState(0);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (content) card.current?.scrollIntoView({ block: "nearest" });
  }, [content]);
  const url = "/runs/" + item.runId + "/approvals/" + item.approvalId;
  const pending = active && !item.decision;
  useEffect(() => {
    if (!pending) return;
    let live = true;
    setError("");
    api(url, preview).then(
      (value) => {
        if (!live) return;
        if (value.callId !== item.callId || value.name !== item.name || value.path !== item.path)
          return setError("操作信息不一致，请刷新。");
        setContent(value);
      },
      (e) => {
        if (live) setError(e.message);
      },
    );
    return () => {
      live = false;
    };
  }, [url, pending, reload, item.callId, item.name, item.path]);

  async function decide(decision: "allow-once" | "reject") {
    setSending(true);
    try {
      await api(url, choice, { decision });
    } catch (e) {
      setSending(false);
      setError(e instanceof Error ? e.message : "决定未送达");
    }
  }
  const command = item.name === "bash";
  const title = command ? "运行命令" : (item.name === "write" ? "写入 " : "编辑 ") + item.path;
  if (!pending)
    return (
      <div className="decision">
        {title} · {item.decision ? labels[item.decision] : "授权已失效"}
      </div>
    );
  return (
    <section ref={card} className="approval" aria-label="待授权">
      <strong>待授权 · {title}</strong>
      <small>有效至 {new Date(item.expiresAt).toLocaleTimeString("zh-CN", { hour12: false })}</small>
      {error ? (
        <p role="alert">
          {error} <button onClick={() => setReload(reload + 1)}>重新获取</button>
        </p>
      ) : !content ? (
        <p>正在获取操作内容…</p>
      ) : (
        <>
          {"command" in content ? (
            <>
              <p>工作目录　{content.workspace}/（只读副本）</p>
              <pre>{content.command}</pre>
            </>
          ) : (
            <>
              <p>{content.stamp ? "原文件 SHA-256　" + content.stamp : "新建文件"}</p>
              <div className="changes" aria-label="完整文件差异">
                {content.before !== null && <pre className="removed">{lines(content.before, "−")}</pre>}
                <pre className="added">{lines(content.after, "+")}</pre>
              </div>
            </>
          )}
          <div className="approval-actions">
            <button disabled={sending} onClick={() => void decide("reject")}>
              拒绝
            </button>
            <button disabled={sending} onClick={() => void decide("allow-once")}>
              {command ? "仅允许这次运行" : "仅允许这次修改"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
