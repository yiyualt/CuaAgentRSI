# CuaAgentRSI V0 技术方案

**状态**　已实现 · 2026-12-15 · [验收记录](acceptance.md)　　[需求规格](spec.md) · [实施任务](tasks.md)

## 关键决策

| 事项 | 建议 | 原因 |
| --- | --- | --- |
| Pi 集成 | 服务端通过 npm 精确锁定 `@earendil-works/pi-coding-agent@1.6.0`，提交锁文件 | 该版本提供会话、工具、模型切换、事件订阅与取消。直接使用 SDK 即可验证产品，无需维护 Pi 源码副本 |
| 进程 | Node.js 22.19+、TypeScript、Fastify，一个服务进程 | 浏览器只访问本机同源服务，Pi SDK 和密钥留在服务端 |
| Web | React、Vite、TypeScript | 生产构建由 Fastify 提供静态文件。开发时由 Vite 将 `/api` 代理到本机服务 |
| 通信 | HTTP 提交操作，SSE 订阅执行事件 | 提交与订阅分离，页面断开后可以从上次收到的事件继续 |
| 持久化 | Pi 的 SessionManager 保存模型上下文，应用单独保存可见执行事件 | 上下文压缩、取消和页面重连时，用户仍能核对原执行过程 |
| TinyRSI | V0 不安装、不调用 TinyRSI | 先得到独立可运行的 Pi 基线。以后在服务端选择本地 SDK 或远程客户端，网页沿用现有会话接口 |

## 目录与职责

以下为 V0 的主要目录和审阅文件。运行与验证步骤见 [README](../../README.md)。

```text
CuaAgentRSI/
├── specs/
│   └── pi-agent-web/
│       ├── spec.md
│       ├── plan.md
│       ├── tasks.md
│       └── acceptance.md
├── web/
├── server/
├── agent/
├── shared/
├── tests/
├── README.md
├── package.json
└── package-lock.json
```

- `web/` 管理当前会话、模型选择、输入、停止、消息和可展开的工具记录。切换会话时解除旧订阅，丢弃迟到的旧视图更新。
- `server/` 提供同源 HTTP 和 SSE，管理会话与执行的对应关系、互斥、事件保存、恢复和访问校验。
- `agent/` 是唯一依赖 Pi SDK 的模块，负责模型解析、会话创建与恢复、工具范围、事件转换和资源释放。
- `shared/` 保存请求、响应和事件的数据结构及运行时校验规则。浏览器不依赖 Pi 内部类型。
- `tests/` 放置跨模块测试、浏览器用例、固定工作目录样本和可控的模型服务。模块单测与对应源码放在一起。
- 根目录用 npm workspaces 管理依赖、构建和测试。README 说明配置、权限、数据位置和验收步骤。V0 不创建空的 `vendor/` 或 `rsi/`。

## 用户发出一条消息后

```mermaid
sequenceDiagram
    actor U as 用户
    participant W as Web
    participant S as Server
    participant P as Pi SDK
    participant M as 模型服务
    U->>W: 选择模型并发送
    W->>S: 创建一次执行
    S->>S: 校验模型、锁定会话、记录开始
    S-->>W: 返回 runId
    par 浏览器接收事件
        W->>S: 订阅本次执行的 SSE
    and 服务端启动执行
        S->>P: 订阅 Pi 事件，调用 prompt
    end
    P->>M: 提交上下文及允许的工具
    opt 需要工具
        M-->>P: 请求调用工具
        P-->>S: 工具开始
        S-->>W: 保存后发送调用信息
        P->>P: 调用受限的工作目录工具
        P-->>S: 工具结束
        S-->>W: 保存后发送结果摘要
        P->>M: 提交工具结果
    end
    loop 逐段输出
        M-->>P: 文本片段
        P-->>S: 文本增量
        S-->>W: 保存后立即发送
    end
    P-->>S: 本次执行结束
    S-->>W: 保存并发送最终状态
```

服务端接受请求后即开始执行，不等待浏览器建立订阅。图中的订阅和 Pi 启动可以先后发生。先产生的事件从记录中补发。

## 服务接口

所有路径相对于 `/api`。会话和执行 ID 由服务端生成。每次发送另附客户端生成的 `requestId`。网络重试沿用原 ID，用户主动重新执行则生成新 ID。

| 方法与路径 | 输入 | 成功结果 |
| --- | --- | --- |
| `GET /models` | 无 | 可选择的 `modelId`、显示名、默认项、配置状态及可公开的错误提示 |
| `POST /sessions` | 无 | 新会话的 `sessionId`，未发消息前视为临时会话 |
| `GET /sessions` | 无 | 当前工作目录中已有执行记录的会话，按最近活动排序 |
| `GET /sessions/:sessionId` | 会话 ID | 最近使用的模型、执行摘要列表、当前活动的 `runId`，用于恢复页面 |
| `POST /sessions/:sessionId/runs` | `requestId`、`modelId`、`text` | 首次接受返回 `202` 和 `runId`。相同请求重试返回原执行 |
| `GET /runs/:runId/events` | 可选 `after` 或 `Last-Event-ID` | SSE 按序补发并跟随执行。历史执行发到终态后关闭 |
| `POST /runs/:runId/abort` | 执行 ID | 返回当前状态。重复停止已结束的执行不改变结果 |

空消息、未知模型或无效游标返回 `400`，禁止的访问返回 `403`，未知资源返回 `404`，会话忙或同一请求 ID 携带不同输入返回 `409`，模型配置不可用返回 `503`。执行已接受后发生的失败通过事件返回。所有错误使用稳定的错误码与可展示的说明。

## 运行和恢复规则

### 会话与模型

1. 从服务端配置加载模型别名、实际模型 ID、提供方、接口地址和密钥环境变量名。用 Pi 的 `ModelRuntime` 接入 OpenAI 兼容服务，SGLang 作为联调目标。前端只能选择已配置的别名。
2. 每个会话对应一个 Pi `SessionManager`。新建使用 `create`，恢复使用服务端记录的文件路径和 `open`。使用独立的 `agentDir` 和显式资源配置，不自动加载用户或项目的扩展、提示模板、技能或命令。
3. 每次执行前检查同一会话内的 `requestId` 和执行锁。恢复后若选中的模型改变，先调用 `setModel` 并核对实际模型。禁用自动重试和静默回退。失败时不得改用其他凭据或模型。
4. 在 `prompt` 之前订阅事件。使用 `message_update` 的文本增量、`message_end` 的最终文本和带调用 ID 的工具事件。最终文本校正同一消息，避免重复拼接。结束后解除本次订阅，释放闲置会话时调用 `dispose`。

### 执行状态与事件

| 当前状态 | 触发条件 | 下一状态 |
| --- | --- | --- |
| `running` | 调用正常结束，或出现未恢复的错误 | `completed` 或 `failed` |
| `running` | 先收到有效停止请求 | `stopping`，调用 Pi 的 `abort()` |
| `stopping` | Pi 已停止且无待处理输出 | `cancelled` |
| `running` 或 `stopping` | 服务重启时发现上次没有终态 | `interrupted` |

同一执行的停止和完成按到达顺序处理。终态只写一次，写入后释放会话锁并忽略迟到事件。正常结束应结合 `agent_settled`、`prompt()` 结果和最终消息判断，不能在某个工具完成或收到 `agent_end` 时提前结束。校验被拒的请求不创建执行。请求被接受后若 Pi 启动失败或抛错，记录失败并释放锁。

每条事件包含 `sessionId`、`runId`、递增的 `seq`、时间、类型和对应数据。SSE 的 `id` 等于 `seq`。

| 事件 | 数据 |
| --- | --- |
| `run.started` | 用户输入、请求 ID、模型别名及实际模型、Pi 版本、可用工具 |
| `text.delta`、`text.final` | 消息 ID 和增量或最终可见文字 |
| `tool.started`、`tool.finished` | 调用 ID、工具名、允许展示的参数、结果摘要或错误、耗时 |
| `run.stopping`、`run.finished` | 停止进度或终态、结束时间和必要的错误说明 |

### 本地数据

- 服务端将数据放在工作目录与仓库之外的用户私有目录，按工作目录和会话区分。Pi 会话文件用于继续推理。每次执行的 JSONL 记录用于界面展示、去重和审阅，不能作为新的用户消息再次发给 Pi。
- 创建会话时保存 Pi 会话 ID 与执行记录的对应关系。Pi 在首条对话消息时才写入会话文件。若执行在此之前失败，仍展示失败记录，后续可重新初始化空上下文。已有历史文件损坏时提示恢复失败，禁止静默覆盖。
- 先追加事件再广播。订阅时将历史补发和实时推送按序衔接。重连优先读取 `Last-Event-ID`，首次加载可用 `after`。客户端按 `runId + seq` 去重，收到终态后主动关闭事件流。
- 刷新、断网和切换会话只移除订阅。服务重启时根据记录恢复历史，补写中断状态，不重放未完成的模型请求或工具操作。

## 访问和工具范围

- 默认只监听本机回环地址。校验允许的 Host、Origin 和请求类型，拒绝跨站访问。浏览器使用同源接口，服务端只向配置中的模型地址发出推理请求。
- 在接入工具前显式禁用所有默认工具。随后用 Pi 的自定义工具注册 `list_workspace` 和 `read_text`，只激活这两项。服务端校验相对路径，拒绝绝对路径、上级目录跳转、符号链接、特殊文件和敏感配置文件。限制目录条数与读取字节数，截断时明确提示。仅指定 `cwd` 无法保证访问范围。
- 禁用内置 Shell、写入和编辑能力。网页不接受任意路径作为工作目录或会话文件。工具活动只显示允许的字段，渲染时将模型和文件内容视为不可信文本。
- 模型认证信息从服务端环境注入，禁止把认证头、原始上游错误、完整请求体或内部推理写入应用日志或事件。Pi 原生会话可能包含输入和工具正文，按私有数据保存，README 说明清理方式。

## 验证方法

| 层次 | 重点 | 对应验收 |
| --- | --- | --- |
| 单元测试 | 模型选择、状态转换、去重、路径边界、错误脱敏 | AC2、AC4–AC6、AC10 |
| 集成测试 | 真实 Pi SDK 连接可控的本机模型服务，覆盖工具、多轮、分段输出、取消和故障恢复 | AC1–AC9 |
| 浏览器测试 | 操作真实页面，校验消息顺序、模型标记、会话隔离、刷新恢复及浏览器可见数据 | AC1–AC10 |
| 真实模型验收 | 使用支持工具调用的 OpenAI 兼容服务读取样本文件并追问，核对事件与恢复结果 | AC1、AC3、AC4、AC7 |

自动测试不依赖付费模型。真实模型验收单独记录服务类型、模型、Pi 版本、观察结果及限制，不能用模拟结果替代。

## Pi 版本依据

方案按 [Pi v1.6.0 SDK](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md) 设计。实施时对照 [会话示例](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/examples/sdk/11-sessions.ts)、[显式资源配置示例](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/examples/sdk/12-full-control.ts) 和 [模型配置说明](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/models-configuration.md) 验证。
