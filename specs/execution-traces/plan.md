# FE-003　执行轨迹与用量分析方案

**已评审 · [验收记录](acceptance.md)**　V1 · 2026-12-17 · CuaAgentRSI 基线 `68cbac7`

[需求规格](spec.md) · [实施任务](tasks.md) · [FE-017 技术方案](../dsh-native-web/plan.md)

## 设计选择

DSH 继续负责执行、会话、工具和授权。生产系统通过插件观察原生事件，在宿主内完成字段筛选和转换。仓内 `rsi/` 负责存储、统计和查询，客户端在原生侧栏显示结果。浏览器关掉后采集仍能继续。沿用 [dsh.lock.json](../../dsh.lock.json) 锁定的源码，保持 `vendor/` 干净。

[FE-017 的宿主样例](../../tests/trajectory/host.mjs)只记住最后结束的会话，读取时又只保留最后一轮。[客户端样例](../../tests/trajectory/client.js)验证了侧栏注册方式。本期复用扩展机制，正式查询必须指定有权限的轨迹，不能共用「最近会话」变量。测试入口仅供隔离测试。

### 代码位置

```text
CuaAgentRSI/
├── scripts/web.mjs
├── production/
│   ├── configs/web.mjs
│   └── plugins/trajectory/
│       ├── package.json
│       ├── host.mjs
│       ├── events.mjs
│       ├── version.mjs
│       └── client.js
├── rsi/trajectory/
│   ├── schema.mjs
│   ├── analysis.mjs
│   ├── store.mjs
│   ├── queue.mjs
│   └── worker.mjs
└── tests/
```

- [scripts/web.mjs](../../scripts/web.mjs) 传递已核验的版本、工作区数据目录和开关。[production/configs/web.mjs](../../production/configs/web.mjs) 根据开关加载本仓插件。
- `production/plugins/trajectory/` 声明 DSH 客户端模块。`host.mjs` 观察事件并注册同源只读接口，`client.js` 注册 `sidebar.panellist` 和 `main`。两者使用同一个入口标识。
- `rsi/trajectory/` 定义与 DSH 解耦的记录格式、纯统计函数和本地存储。模块只接收筛选后的结构化数据，通过 `listTraces` 和 `readTrace` 供页面与后续实验复用。
- `tests/` 保留[原生浏览器回归](../../tests/native.browser.mjs)，增加可重复的时序、用量、恢复和隔离测试。

## 从原生事件构造轨迹

下表依据当前检出的 [DSH 会话定义](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/core/session/src/types.ts)、[执行循环](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/core/agent-loop/src/agent.ts)和[审批事件](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/interaction/user-approval/src/types.ts)。已用真实插件和合成模型核对事件顺序及字段可见性。

| 来源 | 用途 | 关联与例外 |
| --- | --- | --- |
| `session/event` 的 `turn/start`、`turn/end` | 建立和结束一条轨迹 | 同一工作区内按 `sessionId + turn` 唯一定位，分配稳定的 `traceId`。以原生 `seq` 排序、`time` 计时。允许一轮没有步骤。 |
| `step/start`、`step/end` | 记录步骤边界 | 步骤号仅在所属轮次内有效。一个步骤允许多次模型尝试和多个工具请求。 |
| `request/header`、`request/context`、`system/message` | 维护当前模型配置、工具定义和提示词版本 | 请求头可能沿用上一份。按会话维护最新有效配置，不能用头部事件计数。跨轮沿用的配置只读必要元数据，缺少证据时标未知。 |
| `agent/assistant-stream` 与 `assistant/message`、`assistant/attempt` | 模型尝试、时长、用量和结束状态 | 用 Agent 实例和 `attemptId` 暂存开始时间。结束帧的 `outcome.seq` 指向已提交事件，二者合并为一次。失败重试分列。无匹配终点的尝试标为未结算，不能再凭片段数增加调用次数。 |
| `tool/call`、`tool/result` | 记录工具请求与实际结果 | 同轮同一步用 `callId` 配对结果中的 `message.toolCallId`。并行调用按发起顺序展示。仅接受对应调用的原始结果，历史替换不重复记账。 |
| `approval/asked`、`approval/decided` | 记录授权和等待时间 | 先按审批 `id` 配对，再用 `callId` 关联工具。缺少关联时保留独立事件，禁止按出现顺序猜测。批准后仍以实际结果为准。 |

模型尝试按 DSH 可观察的边界计数。模型服务内部重试不可见。以 [流式事件](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/core/agent-loop/src/assistant-stream.ts)的开始与结束记录本地观测耗时，结算事件可能先于结束帧。只保留关联键和计时值。服务重启后仅凭最后一个响应片段无法恢复开始时间，未保存的耗时显示未知。

轮次保留 `completed`、`aborted`、`blocked`、`error`、`max-tokens`、`interrupted` 等原生结束原因。仅有明确的用户取消依据才显示「用户停止」。[DSH 中断恢复](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/core/session/src/repair.ts)可能补写结束事件或工具错误。区分未开始、结果未知与真实执行失败，合成结束时间不作精确耗时。未知事件不猜测语义，影响完整性时标记缺口。

## 记录与版本

| 记录 | 关键字段 | 约束 |
| --- | --- | --- |
| 轨迹 | `schemaVersion, traceId, sessionId, turn, startedAt, endedAt, endReason, completeness, versionId` | 状态、采集完整性、用量覆盖率分开表达。为原生输入和回答保留事件序号引用。 |
| 步骤 | `step, startSeq, endSeq, durationMs` | 按原生事件顺序列出模型尝试、工具和审批。 |
| 模型尝试 | `seq, modelId, configId, status, durationMs, usage` | 包含可确认的模型标识、调用参数摘要与各 Token 计数。缺失数值用 `null`，附缺失原因。 |
| 工具与授权 | `callId, name, requestedAt, resultAt, outcome, errorCode, approvals` | 外部标识映射为轨迹内引用。只保留允许的名称、状态码及时间，原始参数和结果正文不进入记录。 |
| 版本快照 | `versionId, product, harness, model, prompt, tools, skills, memory` | 不可变，随轨迹引用。步骤内配置改变时保存新的引用，保留此前的值。 |

版本快照取自执行环境。启动器分别记录 CuaAgentRSI 的提交和已加载生产配置、插件的内容摘要，以及经核验的 DSH 来源和实际提交。存在未提交的产品修改时标明有改动。没有 Git 信息时用可验证的摘要，提交字段标未知。现有 `CUA_COMMIT` 指向 DSH，不能充当 CuaAgentRSI 提交。

模型以实际消息来源和当时有效的请求配置为准，允许记录模型 ID、思考开关和输出上限等明确字段。远程权重版本不能从别名推断。系统提示词与工具定义仅保留版本摘要，区分产品预设与运行时变化。当前配置明确禁用的 Skill 标为未启用。可变记忆内容不采集，无法核实的策略版本标未知。历史记录不读取当前配置来补值。

## 统计与定位

1. **耗时**　轮次、步骤、工具和授权各用自己的结束时间减开始时间。授权等待属于工具从请求到结果的时段。多个等待区间重叠时按并集计算本步等待，不能相加或把差值称为纯工具执行时间。时间倒退、边界缺失或合成结束时不给出精确值。
2. **用量**　每次尝试结束后只采纳一份用量。优先读取 `assistant/message` 的 `data.usage`，缺失时读取该尝试流中的最后一份有效 `usage`，失败尝试同样处理。流和消息重复上报不能相加。冲突、负数、非整数和不一致的总数标异常。
3. **输入与总量**　依照 [DSH 用量口径](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/llm/token-meter/src/turn-usage.ts)，优先取可信的 `totalTokens`。含缓存输入等于总量减输出。缺总量时，仅在未缓存输入、缓存读、缓存写、输出都可确认时相加。推理 Token 已包含在输出内。例，未缓存输入 80、缓存读 20、缓存写 0、输出 30，其中推理 10，总量为 130。
4. **覆盖范围**　[当前适配器](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/llm/llm-pi-ai/src/stream.ts)在结束或失败时映射用量，不能仅靠存在 `usage` 判断上游已计量。用合成服务验证缺失、默认全零和真实回报。无来源证据的全零按未知处理，不改模型路由、不估算费用。
5. **最高值**　先按步骤汇总，再分别比较步骤耗时和 Token。仅完整可比的步骤参与对应排名，显示并列项、覆盖范围和步骤链接。若都不完整，只显示已知分项。摘要与详情使用同一统计函数。

当前[模型适配代码](../../production/plugins/provider.mjs)会重组上游请求，默认不显式请求流式用量。已验证合成服务主动返回的用量能够传到 DSH。对要求显式请求且支持此参数的模型，可通过 `includeUsage` 开启 `stream_options.include_usage`，默认保持原请求。不能为补取统计而重发一次推理请求。验收时分别列出已验证的模型和仍缺少用量的模型。

## 存储、恢复与访问

- 默认随原生服务加载。以 `CUA_AGENT_RSI_TRACE=0` 关闭，关闭时不注册页面、接口或采集器，不删除旧轨迹，也不事后采集关闭期间的轮次。
- 独立存放在 [工作区专属的 DSH_HOME](../../scripts/web.mjs) 下的 `rsi/trajectory.sqlite`，位于受限工作副本之外。使用项目已采用的 `node:sqlite`。目录仅本机用户可访问，数据库及附属文件保持私有，拒绝符号链接。禁止写入原生会话库、源码目录或 `vendor/`。
- 事件回调只提取允许字段，交给有容量上限的后台写入队列。按工作区、会话和事件序号去重，在同一事务更新记录与进度。流式计时以结算序号补充已有记录。重试落库不能新增调用。列表读取摘要，详情按标识读取，避免每次打开都扫描会话全文。
- 正常退出限时排空队列。重启只检查已登记的未结束或有缺口的轮次，利用 [sessionQuery](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/session-query/session-query/README.zh.md) 只读核对原生事件。跳过继承的历史和已处理事件。无法确认时显示中断或记录不完整。写入首条记录前若进程崩溃，该轮可能没有轨迹，不承诺恢复未持久化的数据。
- 存储不可用、队列溢出或格式不兼容时停止受影响的写入，保留原数据，在 RSI 页报告故障和可确认的缺口。记录故障不能改变模型返回、审批决定或工具调用。[启动器](../../scripts/web.mjs)对必要插件的失败检查保持有效，采集器在自身内部隔离非必要存储故障。
- 通过 DSH 的 `connection.fetch.register` 注册同源只读查询。建议 `GET /api/cua/traces` 接受会话、状态、游标与限制条数，`GET /api/cua/trace` 仅接受 `traceId`。校验原生登录、当前工作区和会话访问权，查询范围由服务端决定。限制分页大小，关闭响应缓存。客户端不能指定数据库路径或提交执行指令。保持 [Gateway 权限范围](../../production/plugins/gateway.mjs)不变。

## 验证与回退

先用独立工作区、合成数据和空白用户目录验证，再做本机浏览器回归。测试对照模型服务收到的请求、文件实际变化和原生事件，检查[工具授权](../../production/plugins/guard.mjs)与[模型适配](../../production/plugins/provider.mjs)行为。将敏感标记放入合成输入、工具结果、报错和内部推理，检查新增数据库及附属文件、接口、日志和页面。只提交脱敏验收结论。

实现后可关闭插件并重启同一版本服务。用原会话继续对话，检查关闭期间没有新增轨迹。重新开启后原记录仍可查询。FE-018 将通过任务标识引用一条或多条轨迹，FE-004 单独保存评测依据与结论。本期不创建实验表、评分接口或生产版本切换逻辑。
