import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  CircleHelp,
  Cpu,
  FileSearch,
  FolderClosed,
  FolderTree,
  LockKeyhole,
  Menu,
  MessageSquare,
  PanelLeft,
  Plus,
  RotateCw,
  Search,
  Settings2,
  Square,
  X,
} from "lucide-react";
import { api } from "./api.js";
import { RunView } from "./RunView.js";
import {
  abortResponse,
  catalog,
  createdRun,
  id,
  sessionDetail,
  sessionInfo,
  type Catalog,
  type SessionInfo,
  type Status,
} from "../shared/protocol.js";
import "./style.css";

const prompts = [
  { icon: FolderTree, label: "梳理项目结构", text: "请查看当前工作目录，梳理主要文件夹和各自的用途。" },
  { icon: BookOpen, label: "阅读 README", text: "请读取 README.md，概括项目的用途和使用方法。" },
  { icon: FileSearch, label: "查找启动方式", text: "请查看项目说明和相关配置，告诉我怎样启动这个项目。" },
];
const currentId = () => id.safeParse(location.hash.slice(1)).data ?? "";
const formatError = (error: unknown) => (error instanceof Error ? error.message : "请求失败");
const narrow = () => matchMedia("(max-width: 760px)").matches;

function App() {
  const [config, setConfig] = useState<Catalog>();
  const [runtime, setRuntime] = useState<SessionInfo["runtime"]>("pi");
  const [history, setHistory] = useState<SessionInfo[]>([]);
  const [selected, setSelected] = useState(currentId);
  const [runs, setRuns] = useState<Array<{ runId: string; status: Status }>>([]);
  const [active, setActive] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [model, setModel] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [side, setSide] = useState(() => !narrow());
  const [menu, setMenu] = useState(false);
  const [offline, setOffline] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const generation = useRef(0);
  const canSend = !!model && !active && !loading && !sending && !offline;
  const empty = !runs.length;
  const selectedModel = config?.models.find((m) => m.modelId === model);

  const refresh = useCallback(async () => {
    try {
      const rows = await api("/sessions", sessionInfo.array());
      setHistory(rows);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);
  const open = useCallback(async (sessionId: string) => {
    const request = ++generation.current;
    setLoading(true);
    setSelected(sessionId);
    setError("");
    setRuns([]);
    setActive(null);
    setDraft("");
    setMenu(false);
    setStopping(false);
    setModel("");
    follow.current = true;
    if (narrow()) setSide(false);
    const hash = sessionId ? "#" + sessionId : "";
    if (location.hash !== hash) window.history.pushState(null, "", location.pathname + hash);
    try {
      const [next, room] = await Promise.all([
        api("/models", catalog),
        sessionId ? api("/sessions/" + sessionId, sessionDetail) : Promise.resolve(null),
      ]);
      if (request !== generation.current) return;
      setConfig(next);
      setOffline(false);
      const choice = room?.modelId ?? next.defaultModel;
      setRuntime(room?.runtime ?? next.defaultRuntime);
      if (choice && !next.models.some((m) => m.modelId === choice))
        setError("历史模型已不可用，请重新选择。");
      else setModel(choice ?? "");
      setRuns(room?.runs ?? []);
      setActive(room?.activeRunId ?? null);
      setStopping(room?.runs.at(-1)?.status === "stopping");
    } catch (e) {
      if (request === generation.current) setError(formatError(e));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const restore = () => {
      void open(currentId());
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        if (narrow()) setSide(false);
      }
      if (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey) && !dialog.current?.open) {
        e.preventDefault();
        void open("");
      }
    };
    restore();
    void refresh();
    const timer = window.setInterval(refresh, 7000);
    window.addEventListener("popstate", restore);
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("keydown", keys);
      clearInterval(timer);
    };
  }, [open, refresh]);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (follow.current && timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
    });
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, [empty]);
  useEffect(() => {
    const field = input.current;
    if (field) {
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
    }
  }, [draft]);
  const onEnd = useCallback(
    (runId: string) => {
      setActive((last) => (last === runId ? null : last));
      setStopping(false);
      void refresh();
    },
    [refresh],
  );

  async function send(text: string) {
    if (!canSend || !text.trim()) return;
    const request = generation.current;
    setSending(true);
    setError("");
    setMenu(false);
    try {
      const room = selected || (await api("/sessions", sessionInfo, {})).sessionId;
      const { runId } = await api(`/sessions/${room}/runs`, createdRun, {
        modelId: model,
        text: text.trim(),
        requestId: crypto.randomUUID(),
      });
      void refresh();
      if (request !== generation.current) return;
      if (!selected) {
        setSelected(room);
        window.history.pushState(null, "", "#" + room);
      }
      follow.current = true;
      setRuns((prev) => [...prev, { runId, status: "running" }]);
      setActive(runId);
      setDraft("");
    } catch (e) {
      if (request === generation.current) setError(formatError(e));
    } finally {
      setSending(false);
    }
  }
  async function stop() {
    if (!active || stopping) return;
    const request = generation.current;
    setStopping(true);
    try {
      await api(`/runs/${active}/abort`, abortResponse, {});
    } catch (e) {
      if (request === generation.current) {
        setError(formatError(e));
        setStopping(false);
      }
    }
  }
  const filtered = history.filter((h) => h.title.toLowerCase().includes(query.trim().toLowerCase()));
  const showSettings = () => dialog.current?.showModal();
  return (
    <div className={side ? "shell expanded" : "shell"}>
      {side && <button className="shade" aria-label="关闭侧栏" onClick={() => setSide(false)} />}
      {side && (
        <aside>
          <div className="brand">
            <img src="/mark.svg" alt="" width="31" height="31" />
            CuaAgentRSI
            <button title="收起侧栏" onClick={() => setSide(false)}>
              <PanelLeft />
            </button>
          </div>
          <button
            className="new"
            onClick={() => {
              setQuery("");
              void open("");
              input.current?.focus();
            }}
          >
            <Plus />
            新建会话<kbd>⌘ K</kbd>
          </button>
          <label className="search">
            <Search />
            <input
              type="search"
              placeholder="搜索会话"
              aria-label="搜索会话"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="section-title">{query ? "搜索结果" : "最近会话"}</div>
          <nav aria-label="历史会话">
            {filtered.map((h) => (
              <button
                key={h.sessionId}
                title={h.title}
                className={selected === h.sessionId ? "current" : ""}
                onClick={() => void open(h.sessionId)}
              >
                <MessageSquare />
                <span>{h.title}</span>
                {h.activeRunId && <i className="dot" />}
              </button>
            ))}
            {!filtered.length && <div className="muted">{query ? "没有匹配的会话" : "暂无历史会话"}</div>}
          </nav>
          <div className="side-footer">
            <button onClick={showSettings}>
              <Settings2 />
              模型设置
            </button>
            <div className="server-state">
              <i className={offline ? "dot off" : "dot"} />
              {offline ? "本机服务未连接" : "本机服务已连接"}
              <small>{runtime === "pi" ? "Pi" : "DSH"}</small>
            </div>
          </div>
        </aside>
      )}
      <main>
        <header>
          {!side && (
            <button title="展开侧栏" onClick={() => setSide(true)}>
              {narrow() ? <Menu /> : <PanelLeft />}
            </button>
          )}
          <span className="folder">
            <FolderClosed />
            {config?.workspace || "工作目录"}
          </span>
          <div className="header-end">
            <span className="readonly">
              <LockKeyhole />
              {runtime === "pi" ? "Pi · 只读模式" : "DSH · 逐次授权"}
            </span>
            <button title="使用说明" aria-label="使用说明" onClick={showSettings}>
              <CircleHelp />
            </button>
          </div>
        </header>
        <div className={empty ? "stage intro" : "stage"}>
          {empty ? (
            <section className="welcome">
              <img src="/guide.svg" width="214" height="118" alt="" />
              <h1>今天想了解什么？</h1>
              <p>
                {runtime === "pi"
                  ? "我可以帮你梳理项目结构、阅读文件，或解答代码问题。"
                  : "我可以搜索和阅读项目。修改文件或运行测试前，会逐次请你确认。"}
              </p>
            </section>
          ) : (
            <div
              ref={timeline}
              className="timeline"
              onScroll={(e) => {
                const el = e.currentTarget;
                follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
              }}
            >
              <div ref={list} className="thread">
                {runs.map((run) => (
                  <RunView
                    key={run.runId}
                    {...run}
                    sessionId={selected}
                    onEnd={onEnd}
                    retry={send}
                    canSend={canSend}
                  />
                ))}
              </div>
            </div>
          )}
          <div className="compose-area">
            {(offline || error) && (
              <div className="notice" role="alert">
                {offline ? "本机服务已断开" : error}
                <button
                  onClick={() => {
                    void open(selected);
                    void refresh();
                  }}
                >
                  <RotateCw />
                  重新加载
                </button>
              </div>
            )}
            {config?.notice && (
              <button className="notice" onClick={showSettings}>
                {config.notice}
                <b>查看配置</b>
              </button>
            )}
            {selectedModel && selectedModel.transport !== "local" && (
              <div className="remote-notice">
                {selectedModel.name} ·{" "}
                {selectedModel.transport === "unknown" ? (
                  "旧版服务未报告传输协议，请确认是否使用了明文 HTTP。"
                ) : (
                  <>
                    远程模型将收到对话和工具结果。
                    {selectedModel.transport === "http"
                      ? "使用明文 HTTP，密钥和内容可能被读取。"
                      : "使用 HTTPS。"}
                  </>
                )}
              </div>
            )}
            <div className="composer">
              <textarea
                ref={input}
                rows={2}
                aria-label="输入消息"
                placeholder="询问当前项目的任何问题…"
                maxLength={32000}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    void send(draft);
                  }
                }}
              />
              <div className="compose-row">
                <div
                  className="model-picker"
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false);
                  }}
                >
                  <button
                    className="picker"
                    aria-expanded={menu}
                    disabled={!!active || loading || sending}
                    onClick={() => (config?.models.length ? setMenu(!menu) : showSettings())}
                  >
                    <Cpu />
                    <span>{selectedModel?.name ?? (config?.models.length ? "选择模型" : "配置模型")}</span>
                    <ChevronDown />
                  </button>
                  {menu && (
                    <div className="options" role="group" aria-label="可选模型">
                      {config?.models.map((m) => (
                        <button
                          key={m.modelId}
                          onClick={() => {
                            setModel(m.modelId);
                            setMenu(false);
                            setError("");
                            input.current?.focus();
                          }}
                        >
                          {m.name}
                          {m.modelId === model && <Check />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <span className="shortcut">
                  {active ? (stopping ? "正在停止" : "正在执行") : "Enter 发送 · Shift + Enter 换行"}
                </span>
                {active ? (
                  <button
                    className="submit"
                    disabled={stopping}
                    title="停止"
                    aria-label="停止"
                    onClick={stop}
                  >
                    <Square fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="submit"
                    title="发送"
                    aria-label="发送"
                    disabled={!canSend || !draft.trim()}
                    onClick={() => void send(draft)}
                  >
                    <ArrowUp />
                  </button>
                )}
              </div>
            </div>
            {empty && (
              <div className="prompts">
                {prompts.map(({ icon: Icon, text, label }) => (
                  <button
                    key={label}
                    onClick={() => {
                      setDraft(text);
                      input.current?.focus();
                    }}
                  >
                    <Icon />
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </main>
      <dialog
        ref={dialog}
        aria-label="模型设置"
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <section>
          <button className="close" title="关闭" onClick={() => dialog.current?.close()}>
            <X />
          </button>
          <h2>模型设置</h2>
          <p>
            在服务端设置环境变量 <code>CUA_AGENT_RSI_MODELS</code>，指定模型配置文件并重启服务。可参照仓库中的{" "}
            <code>models.example.json</code>。
          </p>
          <h3>可用模型</h3>
          {config?.models.length ? (
            config.models.map((m) => (
              <p key={m.modelId}>
                {m.name} · {m.modelId}
              </p>
            ))
          ) : (
            <p>还没有可用模型。</p>
          )}
          <h3>工作目录与隐私</h3>
          <p>
            Pi 仅可列出目录和读取文本。DSH
            默认可查找、检索和读取文本，修改文件和运行前台测试需逐次授权。测试只读项目副本，忽略隐藏路径、依赖目录和超过
            32 KiB
            的文件。对话和执行记录保存在本机。选择远程模型时，消息及工具结果会发送给该服务。请使用不含敏感数据的工作目录。
          </p>
          <button
            className="refresh"
            onClick={() => {
              dialog.current?.close();
              void open(selected);
              void refresh();
            }}
          >
            <RotateCw />
            重新加载配置
          </button>
        </section>
      </dialog>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
