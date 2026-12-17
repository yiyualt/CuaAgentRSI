window.__ModuleLoader__.load({
  id: "cua-rsi-trajectory",
  factory(require) {
    const { createElement: h, useState, useEffect } = require("react");
    const groups = {
      running: "运行中",
      completed: "已结束",
      aborted: "已取消",
      abnormal: "异常",
    };
    const labels = {
      ...groups,
      blocked: "被阻止",
      error: "执行失败",
      "max-tokens": "达到输出上限",
      interrupted: "已中断",
      unknown: "结果未知",
    };
    const outcomes = {
      ok: "执行成功",
      failed: "执行失败",
      rejected: "已拒绝，未执行",
      cancelled: "已取消，未执行",
      unavailable: "无法授权，未执行",
      "not-started": "未执行",
      pending: "等待结果",
      unknown: "结果未知",
      "allowed-once": "允许一次",
      returned: "已返回",
      interrupted: "已中断",
      unsettled: "未结算",
      running: "调用中",
    };
    const css = `
    .cua-rsi{height:100%;width:100%;min-height:0;overflow:auto;box-sizing:border-box;
      color:var(--dsw-alias-label-primary,inherit);font-size:14px;line-height:1.55;font-variant-numeric:tabular-nums;
      --muted:var(--dsw-alias-label-secondary,#68717e);--edge:color-mix(in srgb,currentColor 12%,transparent);
      --soft:color-mix(in srgb,currentColor 4%,transparent);--accent:var(--dsw-alias-state-business-primary,#416be1)}
    .cua-rsi section{max-width:1080px;margin:auto;padding:32px clamp(16px,4vw,52px) 64px;container-type:inline-size}
    .cua-rsi :is(h1,h2,p){margin:0}.cua-rsi h1{font-size:24px;font-weight:650;letter-spacing:-.025em}
    .cua-rsi h2{font-size:16px;font-weight:600;margin:24px 0 12px}
    .cua-rsi .muted,.cua-rsi small{color:var(--muted);font-size:13px}
    .cua-rsi .row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
    .cua-rsi .spread{justify-content:space-between}
    .cua-rsi .bar{margin:22px 0 16px}
    .cua-rsi :is(button,select){font:inherit;cursor:pointer;color:inherit;background:transparent;padding:6px 12px;
      border:1px solid var(--edge);border-radius:9px;white-space:nowrap}
    .cua-rsi button:hover,.cua-rsi select:hover,.cua-rsi summary:hover{background:var(--soft)}
    .cua-rsi button:disabled{opacity:.4;cursor:default}
    .cua-rsi :is(button,select,summary):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .cua-rsi .toolbar{display:grid;grid-template-columns:1fr auto auto;align-items:center;gap:10px;margin-bottom:18px}
    .cua-rsi .filters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:302px;gap:10px}
    .cua-rsi .toolbar :is(button,select){height:36px;box-sizing:border-box;line-height:20px}
    .cua-rsi .filters label{position:relative;min-width:0}
    .cua-rsi .filters select{display:block;appearance:none;width:100%;padding:0 30px 0 12px;text-overflow:ellipsis}
    .cua-rsi .filters label:after{content:"";position:absolute;right:14px;top:50%;width:7px;height:7px;
      border:solid var(--muted);border-width:0 1.5px 1.5px 0;transform:translateY(-70%) rotate(45deg);pointer-events:none}
    @container(max-width:530px){
      .cua-rsi .toolbar{grid-template-columns:1fr auto;margin-bottom:12px}
      .cua-rsi .filters{grid-row:2;grid-column:1/-1;width:100%}}
    .cua-rsi .link{border:0;color:var(--accent);padding:3px 5px;font-weight:500}
    .cua-rsi .pill{display:inline-flex;align-items:center;white-space:nowrap;gap:7px;font-size:13px}
    .cua-rsi .pill:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--muted)}
    .cua-rsi .pill.completed:before{background:#16a280}.cua-rsi .pill.running:before{background:var(--accent)}
    .cua-rsi .pill.abnormal:before{background:#d88631}
    .cua-rsi .list{overflow:auto;border-block:1px solid var(--edge)}
    .cua-rsi table{width:100%;border-collapse:collapse;font-size:13px;text-align:left;white-space:nowrap}
    .cua-rsi :is(td,th){padding:14px 9px;border-bottom:1px solid var(--edge);vertical-align:middle;text-align:left}
    .cua-rsi th{font-weight:500;color:var(--muted);background:var(--soft);padding-block:10px}
    .cua-rsi tbody tr:last-child td{border-bottom:0}
    .cua-rsi tbody tr:hover{background:var(--soft)}
    .cua-rsi td:nth-child(3){max-width:195px;white-space:normal;overflow-wrap:anywhere}
    .cua-rsi .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;
      padding:18px 0;margin-top:18px;border-block:1px solid var(--edge)}
    .cua-rsi .stats b{display:block;font-size:20px;font-weight:550;line-height:1.65}
    .cua-rsi .notice{padding:12px 16px;border-radius:10px;background:var(--soft);margin:12px 0}
    .cua-rsi .empty{margin:12vh auto;text-align:center}
    .cua-rsi details{border:1px solid var(--edge);border-radius:12px;margin:10px 0;overflow-wrap:anywhere}
    .cua-rsi summary{cursor:pointer;padding:14px 16px;line-height:1.8}
    .cua-rsi summary b{font-weight:600;margin-right:14px}
    .cua-rsi .detail{padding:2px 18px 15px}
    .cua-rsi .item{border-top:1px solid var(--edge);padding:12px 0}
    .cua-rsi .item p{margin-top:5px}
    .cua-rsi .meter{height:4px;background:var(--soft);border-radius:3px;margin:0 16px 12px}
    .cua-rsi .meter div{height:100%;border-radius:inherit;background:var(--accent)}
    .cua-rsi dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 18px;margin:0}
    .cua-rsi dd{margin:0;overflow-wrap:anywhere;font-size:13px}.cua-rsi dt{color:var(--muted);font-size:13px}
    @media(max-width:640px){.cua-rsi section{padding-top:20px}.cua-rsi h1{font-size:21px}.cua-rsi .row{gap:7px}}
    `;
    const box = (cls, ...c) => h("div", { className: cls }, ...c);
    const hint = (...c) => h("span", { className: "muted" }, ...c);
    const btn = (text, onClick, props = {}) => h("button", { type: "button", onClick, ...props }, text);
    const num = (n) => (n == null ? "未知" : n.toLocaleString("zh-CN"));
    const time = (n) => (n == null ? "未知" : n < 1000 ? n + " ms" : +(n / 1000).toFixed(2) + " 秒");
    const date = (n) => new Date(n).toLocaleString("zh-CN", { hour12: false });
    const session = (id) => id.replace(/^session-/, "").slice(0, 8);
    function status(s, detailed = false) {
      const group = Object.hasOwn(groups, s.status) ? s.status : "abnormal";
      const reason = s.userStopped ? "用户停止" : labels[s.status];
      return h(
        "span",
        { className: "pill " + group, title: reason },
        detailed ? reason : groups[group],
        s.incomplete ? " · 记录不完整" : "",
      );
    }
    function tokens(u) {
      if (u.complete) return num(u.total);
      return (
        (u.total == null ? "未知" : "已知 " + num(u.total)) +
        (u.attempts ? " · " + u.known + "/" + u.attempts : "")
      );
    }
    const breakdown = (u) =>
      "输入 " +
      num(u.input) +
      " · 输出 " +
      num(u.output) +
      " · 缓存读 " +
      num(u.cacheRead) +
      " · 缓存写 " +
      num(u.cacheWrite);
    function fields(values) {
      return h(
        "dl",
        null,
        Object.entries(values).flatMap(([k, v]) => [
          h("dt", { key: k }, k),
          h("dd", { key: k + "-v" }, v ?? "未知"),
        ]),
      );
    }
    function versions({ product, harness, prompt, policy, skills, memory, versionId }) {
      return h(
        "details",
        null,
        h("summary", null, "版本与配置"),
        box(
          "detail",
          fields({
            版本标识: versionId,
            CuaAgentRSI: (product.commit ?? "未知") + (product.dirty ? " · 有本地改动" : ""),
            生产配置摘要: product.digest,
            "DSH 来源": harness.source,
            "DSH 提交": harness.commit,
            预设提示词摘要: prompt,
            工具策略摘要: policy,
            Skill: skills === "disabled" ? "未启用" : "未知",
            Memory: memory === "disabled" ? "未启用" : "未知",
          }),
        ),
      );
    }
    function attempt(a, i) {
      const c = a.config,
        u = a.usage;
      const reason = {
        missing: "未上报",
        invalid: "用量无效",
        conflict: "用量冲突",
        incomplete: "缺少总量",
        "unverified-zero": "无法确认全零用量",
      }[u.reason];
      return h(
        "div",
        { className: "item", key: "m" + i },
        box(
          "row spread",
          h("strong", null, "模型调用 " + (i + 1) + " · " + (c.modelId ?? "未知")),
          hint(outcomes[a.status], " · ", time(a.durationMs)),
        ),
        h(
          "p",
          null,
          num(u.total),
          " Token",
          reason ? " · " + reason : "",
          a.errorCode ? " · " + a.errorCode : "",
        ),
        hint(breakdown(u)),
        h(
          "details",
          null,
          h("summary", null, "调用配置"),
          box(
            "detail",
            fields({
              "模型 ID": c.modelId,
              权重版本: c.weights,
              最大输出: c.maxTokens,
              上下文: c.contextWindow,
              思考模式: c.thinking == null ? "未知" : c.thinking ? "开启" : "关闭",
              配置摘要: c.configId,
              运行时提示词摘要: c.prompt,
              工具定义摘要: c.tools,
              原生事件: a.seq,
            }),
          ),
        ),
      );
    }
    const operations = {
      getCapabilities: "检查能力",
      listApps: "查看应用",
      findApps: "查找应用",
      getApp: "选择应用",
      activate: "激活应用",
      launchApp: "启动应用",
      show: "显示窗口",
      listWindows: "查看窗口",
      getState: "读取界面",
      screenshot: "截取窗口",
      listActions: "查看控件操作",
      getActionSchema: "查看操作参数",
      performAction: "执行控件操作",
      invoke: "触发控件",
      click: "点击",
      drag: "拖动",
      mouseMove: "移动指针",
      pressKey: "按键",
      scroll: "滚动",
      typeText: "输入",
      paste: "粘贴",
      setValue: "设置内容",
      selectText: "选择文本",
    };
    const toolName = (t) =>
      t.name === "cua"
        ? "电脑操作 · " + (t.readback ? "操作后回读" : (operations[t.method] ?? "未知动作"))
        : t.name;
    function approval(a) {
      return h(
        "p",
        { className: "muted", key: a.seq },
        a.category === "application"
          ? "应用授权 · "
          : a.category === "system-input"
            ? "系统键鼠授权 · "
            : "授权 · ",
        a.category && a.outcome === "allowed-once"
          ? a.scope === "persistent"
            ? "始终允许"
            : "本次会话允许"
          : a.scope === "persistent" && a.outcome === "rejected"
            ? "始终拒绝"
            : (outcomes[a.outcome] ?? "未知"),
        " · 等待 ",
        time(a.durationMs),
      );
    }
    function tool(t) {
      return h(
        "div",
        { className: "item", key: "t" + t.seq },
        box(
          "row spread",
          h(
            "strong",
            null,
            toolName(t) +
              " · " +
              (t.name === "cua" && t.outcome === "ok" ? "工具已返回" : outcomes[t.outcome]),
          ),
          hint("请求至结果 ", time(t.durationMs)),
        ),
        t.approvals.map(approval),
        typeof t.dispatched === "boolean" && hint(t.dispatched ? "已派发输入" : "未派发输入", ""),
        t.operations?.map((op, i) =>
          h(
            "p",
            { key: "op" + i, className: "muted" },
            "已提交 · ",
            operations[op.method] ?? "未知动作",
            op.application ? " · 应用 " + op.application : "",
            op.systemInput ? " · 系统键鼠" : "",
          ),
        ),
        t.errorCode && hint("结果代码 ", t.errorCode),
      );
    }
    function step(s, max) {
      return h(
        "details",
        { key: s.step, "data-step": s.step },
        h(
          "summary",
          null,
          h("b", null, "第 " + s.step + " 步"),
          [s.attempts.length + " 次模型调用", ...s.tools.map(toolName)].join(" · "),
          "　",
          hint(
            time(s.durationMs),
            s.tools.some((t) => t.approvals.length) ? "（等待授权 " + time(s.waitMs) + "）" : "",
            "　",
            tokens(s.usage),
            " Token",
          ),
        ),
        s.durationMs != null && max > 0
          ? box("meter", h("div", { style: { width: (100 * s.durationMs) / max + "%" } }))
          : null,
        box("detail", s.attempts.map(attempt), s.tools.map(tool)),
      );
    }
    function leader(title, rank, n) {
      return box(
        "row",
        hint(rank.eligible < n ? "已知步骤中" + title : title),
        !rank.steps.length
          ? "暂无可比较的步骤"
          : rank.steps.map((i) =>
              btn(
                "第 " + i + " 步",
                (e) => {
                  const row = e.currentTarget.closest(".cua-rsi").querySelector('[data-step="' + i + '"]');
                  row.open = true;
                  row.querySelector("summary").focus({ preventScroll: true });
                  row.scrollIntoView({ block: "center" });
                },
                { className: "link", key: i },
              ),
            ),
      );
    }
    function detail(data, openSession) {
      const { summary: s, steps, version, longest, mostTokens, unlinkedApprovals } = data;
      const stat = (title, value) => box("", hint(title), h("b", null, value));
      return box(
        "",
        box("row spread", h("h1", null, "第 " + s.turn + " 轮"), status(s, true)),
        box(
          "row",
          hint(date(s.startedAt), " · 会话 ", session(s.sessionId)),
          btn("返回原会话", () => openSession(s.sessionId), { className: "link" }),
        ),
        h("small", null, "轨迹 ID · ", s.traceId),
        box(
          "stats",
          stat("本轮耗时", time(s.durationMs)),
          stat("模型调用", s.modelCalls),
          stat("工具请求", s.toolCalls),
          stat("Token", tokens(s.usage)),
        ),
        box("bar muted", breakdown(s.usage), " · ", s.usage.known, "/", s.modelCalls, " 次有用量"),
        s.errorCode && box("notice", "错误类别 · ", s.errorCode),
        s.incomplete && box("notice", "部分事件或耗时无法确认，请核对实际执行结果。"),
        box(
          "notice row spread",
          leader("耗时最长", longest, steps.length),
          leader("Token 最多", mostTokens, steps.length),
        ),
        h("h2", null, "执行步骤"),
        steps.length ? steps.map((s) => step(s, longest.value)) : hint("本轮尚无执行步骤"),
        unlinkedApprovals.length > 0 &&
          box("notice", "无法关联到工具的授权", unlinkedApprovals.map(approval)),
        versions(version),
      );
    }
    function select(title, value, options, set) {
      return h(
        "label",
        null,
        h(
          "select",
          { "aria-label": title, value, onChange: (e) => set(e.target.value) },
          h("option", { value: "" }, title),
          Object.entries(options).map(([id, name]) => h("option", { value: id, key: id }, name)),
        ),
      );
    }
    function Page({ openSession }) {
      const [id, choose] = useState(""),
        [filter, setFilter] = useState({}),
        [pages, go] = useState([]);
      const [rev, reload] = useState(0),
        [result, setResult] = useState({});
      const params = new URLSearchParams();
      if (id) params.set("traceId", id);
      else {
        for (const [k, v] of Object.entries(filter)) if (v) params.set(k, v);
        if (pages.length) params.set("cursor", pages.at(-1).join(","));
        params.set("limit", "15");
      }
      const path = "/api/cua/" + (id ? "trace" : "traces") + "?" + params;
      const { data, error } = result.path === path ? result : {};
      useEffect(() => {
        const controller = new AbortController();
        let timer;
        async function load() {
          try {
            const response = await fetch(path, { cache: "no-store", signal: controller.signal });
            if (!response.ok) throw response.status;
            const value = await response.json();
            if (controller.signal.aborted) return;
            setResult({ path, data: value });
            if (value.summary?.status === "running" || value.items?.some((s) => s.status === "running"))
              timer = setTimeout(load, 2000);
          } catch (code) {
            if (!controller.signal.aborted)
              setResult({
                path,
                error: [401, 403, 404].includes(code)
                  ? "该记录不存在或无权访问。"
                  : "轨迹采集或查询暂不可用，部分记录可能缺失。",
              });
          }
        }
        load();
        return () => {
          controller.abort();
          clearTimeout(timer);
        };
      }, [path, rev]);
      function update(key) {
        return (value) => {
          setFilter({ ...filter, [key]: value });
          go([]);
        };
      }
      const filters = () =>
        box(
          "filters",
          select(
            "全部会话",
            filter.sessionId ?? "",
            Object.fromEntries((result.data?.sessionIds ?? []).map((id) => [id, "会话 " + session(id)])),
            update("sessionId"),
          ),
          select("全部状态", filter.status ?? "", groups, update("status")),
        );
      const pageList = () =>
        box(
          "",
          !data.items.length
            ? box(
                "empty muted",
                filter.status || filter.sessionId
                  ? "没有符合条件的轨迹"
                  : "暂无执行轨迹。发送一条消息后可在这里查看执行过程。",
              )
            : box(
                "list",
                h(
                  "table",
                  null,
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      ["轮次", "开始时间", "模型", "状态", "耗时", "Token"].map((k) =>
                        h("th", { key: k }, k),
                      ),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    data.items.map((s) =>
                      h(
                        "tr",
                        { key: s.traceId },
                        h(
                          "td",
                          null,
                          btn("第 " + s.turn + " 轮", () => choose(s.traceId), { className: "link" }),
                          h("br"),
                          hint(session(s.sessionId)),
                        ),
                        h("td", null, date(s.startedAt)),
                        h("td", null, s.models.join(" · ") || "未知"),
                        h("td", null, status(s)),
                        h("td", null, time(s.durationMs)),
                        h("td", null, tokens(s.usage)),
                      ),
                    ),
                  ),
                ),
              ),
          (pages.length > 0 || data.next) &&
            box(
              "row bar",
              btn("上一页", () => go(pages.slice(0, -1)), { disabled: !pages.length }),
              hint("第 ", pages.length + 1, " 页"),
              btn("下一页", () => go([...pages, data.next]), { disabled: !data.next }),
            ),
        );
      return h(
        "div",
        { className: "cua-rsi" },
        h("style", null, css),
        h(
          "section",
          { key: id },
          box(
            id ? "row spread" : "toolbar",
            id ? btn("← 执行轨迹", () => choose(""), { className: "link" }) : h("h1", null, "执行轨迹"),
            !id && filters(),
            btn("刷新", () => reload((n) => n + 1)),
          ),
          id && box("bar"),
          error
            ? box("notice", error)
            : !data
              ? box("empty muted", "正在读取轨迹…")
              : id
                ? detail(data, openSession)
                : pageList(),
        ),
      );
    }
    const Icon = ({ size }) =>
      h(
        "svg",
        {
          width: size || 18,
          height: size || 18,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.8,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": true,
        },
        h("path", { d: "M3 12h4l3-8 4 16 3-8h4" }),
      );
    return {
      inject: ["slots", "uiWorkspace"],
      apply(ctx) {
        const id = "cua-rsi-trajectory";
        ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: id }, () =>
            h(Page, { openSession: (s) => ctx.uiWorkspace.openSession(s) }),
          ),
        );
        ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register({ name: "sidebar.panellist", id, order: 10, label: () => "RSI" }, Icon),
        );
      },
    };
  },
  meta: () => ({}),
});
