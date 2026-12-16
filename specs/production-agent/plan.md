# FE-016　DSH 接入方案

**已验收 · [实施及验收记录](acceptance.md) · 新会话默认使用 DSH**　2026-12-17

[需求规格](spec.md) · [实施任务](tasks.md) · [V0 方案](../pi-agent-web/plan.md)

## 实施说明

本版将 SDK 运行时放在 [agent/dsh](https://github.com/yiyualt/CuaAgentRSI/tree/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/dsh)，入口见 [agent/runtime.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/runtime.ts)。会话映射使用同一 UUID 和独立目录，恢复时核对身份及工作目录。Fastify 处理网页请求，临时模型代理使用 Node HTTP 监听随机回环端口。授权状态由 [server/approvals.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/server/approvals.ts) 管理。前台命令限制、原生工具验证和两条路由的结果见[验收记录](acceptance.md)。以下保留评审时的设计。

## 方案摘要

沿用 React、Fastify、HTTP 提交和 SSE 订阅。服务端按会话选择执行器，首选 DSH 官方 TypeScript SDK 和完整的 `sdk` 配置。每次执行独占一个 DSH 子进程，结束后关闭，下次从同一会话存储恢复。这样停止一个任务不会关闭其他会话。首次启动延迟与内存占用由先行验证实测。

先证明原生工具可受控地工作，再替换新会话的默认执行器。现阶段保留本机服务配置，不复制 DSH 仓库到 `vendor/`，不要求用户启动 DSH Web 或 TUI。

## 已核对的条件

建议先验证 `@deepseek-ai/dsh-sdk-client@0.3.0-rc.3` 与同版 `@deepseek-ai/dsh`。该版本仍是候选发布版，能否采用取决于实测。以下依据均固定到上游的 `dsh-v0.3.0-rc.3` 标签。

| 事实与依据 | 对实现的影响 |
| --- | --- |
| [运行时包](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/apps/cli/package.json) 要求 Node `^24.22.3` 或 `>=26.13.1`。V0 支持 Node 22.19+。 | 在独立的 Node 24.22.3 环境验证整套应用。将 SDK、运行时和协议包锁到同版，核对 peer 依赖。通过后再调整项目 engines、锁文件与安装说明。 |
| [SDK 客户端](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/sdk/client/README.md) 通过标准输入输出上的 JSON-RPC 管理子进程。[协议](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/sdk/protocol/README.md) 没有单轮取消方法。 | 使用低层 `HarnessClient` 订阅后再提交输入。超时只代表等待结束。停止时必须确认运行时和命令后代均已退出。 |
| [完整 SDK 配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/bundle/sdk-app/README.md) 和[工具目录](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/tool-catalog.md) 包含文件、检索及命令能力。 | 使用受控配置加载所需插件，核对每个实际注册名与模型请求里的工具列表。目录中有这个工具，并不能证明当前配置已加载。 |
| [文件沙箱](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/fs/fs-sandbox/README.md) 的只读模式限制修改，读取仍沿用本地文件系统行为。[工具执行流程](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/tool-execution-pipeline.md) 有执行前策略与守卫。 | 不能靠默认权限保证工作区边界，也不能假定每次写入都会触发内置询问。必须验证读隔离、强制询问和执行前复核。 |
| [SDK 服务端](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/sdk/server/README.md) 支持按初始化的模型恢复会话。审批参数中的 `callId` 可缺省。[模型配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/user/guide/providers.md) 支持自定义 OpenAI 兼容服务。 | 核对模型切换、恢复和实时可见文字。无法关联到准确工具参数的审批一律拒绝。 |

## 先行验证与决策

以只含随机测试值的临时项目和独立数据目录做实验。禁止复用个人 DSH 配置、会话、全局插件和凭据。保留脱敏的请求形状、通知时序、工具清单和磁盘前后对比。

| 必须证明 | 验证方法 | 失败时的处理 |
| --- | --- | --- |
| 能运行且能切换模型 | 干净安装后用测试端点检查请求，再接支持工具调用的本地模型。让 A 写入上下文标记，关闭进程，以 B 恢复并追问。 | 优先检查版本、路由、模板及工具协议。记录不支持的组合，禁止自动改用远程模型。 |
| 有真实流式输出 | 让测试端点分两段返回，中间暂停。先在 SDK 订阅端验证第一段先于结束信号到达，集成后在网页重复验证。 | 若 SDK 只有完整消息，验证 DSH 插件能否转发可见文本增量。禁止事后切分成假流式。 |
| 可以约束原生工具 | 观察真实工具调用、审批和结果。批准前检查磁盘、进程与网络，拒绝后再查。覆盖搜索越界、重复审批和并行请求。 | 内置询问覆盖不足时，用受控 DSH 策略插件强制审批。无法确保安全时禁用相关能力，停止默认切换。 |
| 能停止与恢复 | 在生成、等待、命令执行期间关闭独占子进程。确认子进程树退出，重启后不重放副作用。 | 任何残留进程、错误续跑、串会话或重复执行均阻止切换。 |

先行验证没有通过时，交付证据、具体差异和备选方案供复审。不得用自编工具冒充 DSH 原生工具，也不自动选定另一套 Agent。

## 调用与数据流

```mermaid
sequenceDiagram
    actor U as 网页用户
    participant S as CuaAgentRSI 服务
    participant D as DSH 独占子进程
    participant M as 已选模型
    U->>S: 提交消息、模型别名和 requestId
    S->>S: 校验、去重、锁定会话，落盘 run.started
    S-->>U: runId，随后通过 SSE 回放和订阅
    S->>D: 初始化、恢复或新建会话、订阅、发送
    D->>M: 经服务端指定路由请求模型
    M-->>D: 可见文本和工具调用
    D-->>S: 通知工具请求及参数
    opt 修改文件或执行命令
        D->>S: 请求一次性授权
        S-->>U: 展示差异或完整命令
        U->>S: 批准一次或拒绝
        S-->>D: 返回仅对该次调用有效的决定
    end
    D->>D: 重新检查约束，获准才执行
    D-->>S: 工具结果、后续回答、结束原因
    S->>S: 确认退出，写入唯一终态
    S-->>U: 发送已保存的执行记录
```

### 模块分工

| 改动位置 | 责任 |
| --- | --- |
| [agent/pi.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/pi.ts) 和拟新增的 `agent/runtime.ts`、`agent/dsh.ts` | 提取当前 `Execute` 契约，共享输入、事件回调、授权回调和取消信号。执行器报告身份、版本和工具声明。Pi 仅处理旧会话及回退期新会话。 |
| [server/app.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/server/app.ts)、[server/config.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/server/config.ts) | 根据后端配置选择默认执行器和模型。管理受控 DSH 配置、模型代理与授权入口。沿用同源、回环地址、请求大小和参数校验。 |
| [server/runs.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/server/runs.ts) | 管理会话绑定、执行互斥、请求去重、待授权项、终态及恢复。去掉对 Pi 版本和固定工具名的直接依赖。 |
| [shared/protocol.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/shared/protocol.ts) | 同时解析 V0 与新事件，增加运行时信息、授权和结构化工具结果。共享模块不引用 DSH 类型。 |
| [web/main.tsx](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/web/main.tsx)、[web/RunView.tsx](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/web/RunView.tsx)、[web/api.ts](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/web/api.ts) | 展示 Agent、模型、传输风险、工具及决定。批准按钮只绑定服务端生成的请求，页面不提供任意命令执行接口。 |

### 一次执行的生命周期

1. 服务端只接受现有 `requestId / modelId / text`。重复请求返回原 `runId`，同编号不同内容或忙碌会话返回 409。会话绑定固定，模型每次执行单独锁定。
2. 在仓库与工作目录外，为每个会话指定独立 `dshHome`，为每次执行建立隔离进程。使用已锁定的可执行文件和受控配置，禁止自动加载个人或工作区插件、技能、启动脚本和模型回退。恢复时重新核对目录与权限。
3. 注册审批处理器并启用 `approvalRequests`，初始化工作目录和模型。先订阅，已存在会话调用 `session/resume`。用 `session/prompt` 发送普通文本，避免把输入当作权限或配置命令。核对持久化入队回执，过滤其他会话和恢复期通知。
4. 用 `session/wait`、根会话结束原因和已消费的通知共同判断完成。排队成功、一次工具返回或一次空闲通知都不足以判断成功。关闭客户端并确认退出后再释放会话锁。
5. 收到停止时先进入 `stopping`，撤销待授权项，停止接收新的工具请求。关闭 SDK，超过清理期限则终止该次执行的进程组并核实退出。清理失败时锁住受影响会话并报错。服务异常退出后将未结束记录标记为 `interrupted`，核查遗留进程，禁止代替用户补发请求。

### 模型与凭据

- 沿用服务端模型别名、模型 ID、上下文、输出上限、思考配置和超时。先测支持工具调用的本地 OpenAI 兼容端点，再验证现有 DeepSeek 网关。测试服务使用独立端口和数据目录。当前本地模型已停用，联调时单独启动测试端点，用完恢复原状态。
- 拟由 Fastify 提供仅绑定回环地址的临时模型转发端点。每次执行签发短期凭证，限定路由、模型和生命周期。只转发所需的 Chat Completions 请求和流式响应，服务端注入上游密钥。禁止客户端自选地址、转发任意请求头或跟随跨地址跳转。执行结束撤销凭证。
- 命令执行环境与模型调用环境分离。工具不继承上游密钥或代理凭证，不可读取运行数据。保留现有 HTTPS 默认值及单一 HTTP 来源例外，网页对明文远程模型明确提示。验收报告分别记录请求与响应中的模型 ID，隐藏地址、令牌和原始响应。网关回传的名称不能单独证明底层权重版本。

## 工具和授权

| 原生工具候选 | 授权和限制 |
| --- | --- |
| `glob`、`grep`、`read` | 自动执行合规只读操作。沿用 [V0 文件限制](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/tools.ts)，包括隐藏路径、配置和密钥文件、软硬链接、单文件 32 KiB 读取限制。对检索过程限制遍历范围与返回数量，禁止先读取敏感内容再过滤输出。 |
| `write`、`edit` | 仅允许项目内普通文本。展示目标、原文件摘要与完整差异。逐次批准后复核文件身份和内容，目标变化必须重新申请。无法完整展示时拒绝。 |
| `bash` | 每次命令均需确认。展示固定目录和完整命令。以独立进程执行，限制时间、输出、文件和网络权限。项目以只读方式提供，临时写入只允许隔离目录。禁止后台驻留和继承上次命令环境。 |

仅允许表内工具。禁用电脑控制、终端管理、MCP、子 Agent、插件管理、联网工具等入口。先在受限工作区与操作系统沙箱中验证读写范围，应用内路径校验作为补充。若平台无法约束某项能力，拒绝并说明原因。

通过 `tools/pre-execute` 强制对每次编辑、写入和命令调用发起询问，执行前守卫再次核对目标及参数。关联同一执行的 `tool/call` 与 `approval/request`。缺少调用编号、完整参数、合法工作目录或可信对应关系时不放行。不得根据模型描述或通知到达顺序猜测对应操作。

受控配置应把原生文件修改范围限制到指定工作区，并在 `fs/write-intent` 和 `fs/edit-intent` 处复核对应的一次性许可。没有许可、操作不一致或文件已改变都要拒绝。禁止为完成一次操作而把整个会话切换为完全访问。命令进程单独使用只读项目视图，默认禁止联网。

### 网页授权协议

- 复用 `GET /api/runs/:runId/events`。新增 `approval.requested` 和 `approval.resolved`。服务端生成 `approvalId`，绑定会话、执行、工具调用、归一化参数摘要、文件前置状态和过期时间。完整预览只在该次授权有效时通过同源接口获取，持久记录保留脱敏摘要和决定。
- 新增 `GET /api/runs/:runId/approvals/:approvalId` 取当前预览。新增同路径 `POST`，请求体仅允许 `{"decision":"allow-once"}` 或 `{"decision":"reject"}`。浏览器不能改写待执行内容。
- 以执行为单位串行展示待授权操作。建议服务端将请求置为待处理后 5 分钟过期。计时不依赖浏览器在线，刷新不续期。首次有效决定原子写入后才回送 DSH。重复相同决定返回已有结果，冲突决定返回 409，失效返回 410，错误归属返回 404。仅有效批准映射为 DSH 的 `allowed-once`，拒绝映射为 `rejected`，停止和过期映射为 `cancelled`。断开运行时作废所有未决许可。
- 批准只允许尝试一次。批准记录与执行结果分开保存。若进程在写入后、结果落盘前中断，标记「结果待核对」，保留现场，不自动重试。

## 事件、会话与回退

| 来源 | 应用记录和显示 |
| --- | --- |
| 接受任务 / 运行时就绪 | 新 `run.started` 记录版本标记、运行时、模型、策略版本和声明工具。就绪时核对实际工具清单，超出范围立即终止。 |
| 可见回答 | 增量对应 `text.delta`，提交对应 `text.final`，同一消息按 ID 合并。屏蔽内部推理、原始协议帧和凭据。 |
| `tool/call`、审批、实际分派、`tool/result` | 新增 `tool.requested` 表示收到调用意图。实际分派才产生 `tool.started`。用 `callId` 关联授权及 `tool.finished`，保存结果或拒绝原因。被拒绝的操作不生成虚假的执行成功记录。 |
| 停止、关闭、故障 | 用户停止时沿用 `run.stopping`。每次执行只持久化一个 `run.finished`。区分完成、取消、失败和中断。所有事件先写本机 JSONL，再按 `seq` 推送，重连按游标补发。 |

V0 的 `run.started.piVersion` 可识别旧 Pi 会话，读取时归一化为 Pi 元数据。保留原 `runs/` 和 `sessions/` 文件，不批量改写。新记录使用 `schemaVersion: 2` 和 `runtime: { id, version }`。新建会话时由服务端选择执行器，列表与详情返回绑定信息。当前实现使用 Zod 按事件类型分派，读取旧版开始事件时先转换为统一结构，再执行后续校验。用应用会话 ID 定位 DSH 独立存储并持久化对应的根会话 ID。映射缺失、损坏或冲突时保留记录、阻止发送，禁止静默新建空会话。

验收通过后，服务默认使用 `dsh` 创建新会话。回退时设置 `CUA_AGENT_RSI_DEFAULT_RUNTIME=pi` 并重启，保留 DSH 数据。不得直接使用只理解 V0 事件的旧程序写入混合数据目录。
