# FE-017　DSH 源码管理与原生 Web 启动方案

**已评审**　2026-12-17　实施前基线 `f0ec726`

[需求规格](spec.md) · [实施任务](tasks.md) · [FE-016 验收记录](../production-agent/acceptance.md)

## 哪些代码放在哪里

**只保留一条生产启动路径。** CuaAgentRSI 根据仓库中的版本记录准备 DSH 源码，运行该源码构建出的原生 Web。用户在项目根目录执行 `npm start`，启动器负责准备和启动，DSH 自己提供网页、认证、会话、工具及实时通信。

以下是实施后的目标布局，`rsi/` 留到引擎开发时创建。

```text
CuaAgentRSI/
├── dsh.lock.json                 DSH 仓库地址和固定提交
├── scripts/                      源码准备、构建检查和启动
├── production/
│   ├── configs/                  产品预设、提示词和模型映射
│   └── plugins/                  工具策略、宿主与客户端扩展
├── rsi/                          后续的评测和优化算法
├── vendor/                       本机生成，父仓库忽略
│   └── deepseek-harness/         有独立 Git 历史的 DSH 源码及构建产物
└── specs/                        特性规格、方案与任务
```

| 修改内容 | 修改和提交的位置 | 生产如何采用 |
| --- | --- | --- |
| 提示词、技能、模型配置、工具策略、可以通过插件实现的记忆逻辑 | 在 CuaAgentRSI 的 `production/` 提交配置或插件。密钥只保留引用。 | 加载通过验证的产品版本。仅改提示词无需重建 DSH。 |
| DSH 内部执行循环、无法通过扩展点实现的行为 | 从锁定提交创建独立实验检出，修改后提交到受控 DSH Fork。 | 复测后在 CuaAgentRSI 更新仓库地址和完整提交 ID，经发布评审后重新构建。 |
| 评测与优化算法 | 后续在同一 CuaAgentRSI 仓库的 `rsi/` 中维护 RSI 引擎。 | 实验管理调用引擎，生产 Agent 不依赖实验进程。 |

`vendor/deepseek-harness/` 只存放可重建的生产源码及产物。CuaAgentRSI 通过 `.gitignore` 忽略 `/vendor/`，不提交 DSH 源码、子模块指针、依赖或构建产物。会话、凭据和实验结果存放在源码目录之外。

当工作区包含 CuaAgentRSI 自身时，按真实路径在遍历前排除本项目管理的 `vendor/`，包括临时下载和升级备份。文件浏览、检索、写入和命令都使用受限工作区。其他项目中恰好同名的目录仍按项目原有策略处理。

## 版本选择

CuaAgentRSI 使用以下 [dsh.lock.json](../../dsh.lock.json) 固定上游版本。

```json
{
  "repository": "https://github.com/deepseek-ai/deepseek-harness.git",
  "commit": "181d6850adc0aee018af2e4d66def7f42f23e3be"
}
```

- [FE-016 原依赖](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/package.json)使用 `0.3.0-rc.3`。已核对官方标签 `dsh-v0.3.0-rc.3` 对应上述提交。选用相同版本便于对照原有行为。默认分支与标签只用于查找版本，实际启动只认完整提交。
- 该提交的 [package.json](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/package.json) 声明 Node.js `^24.22.3 || >=26.13.1` 和 `pnpm@11.28.5`。建议以 Node.js 24.22.3 首验。根项目以 `package-lock.json` 锁定启动器和本地 pnpm，DSH 用该提交自己的 `pnpm-lock.yaml`。
- 更换 Fork 只需在评审中更改来源和提交，并核对工具链与插件兼容性。面向开源用户发布的提交必须能从配置的远端公开检出。用户不需要预先创建 Fork 或已有本机 DSH 仓库。
- 已核对 [官方源码构建说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/README.zh.md#run-from-source) 与 [CLI 源码入口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/apps/cli/reference/README.zh.md#源码执行)。实施结果见[验收记录](acceptance.md)。

## 首次启动与再次启动

```mermaid
flowchart TD
    A["npm start"] --> B["读取版本记录，取得实例锁"]
    B --> C{"本地源码状态"}
    C -->|"首次启动"| D["下载指定提交并核验"]
    C -->|"来源和提交一致，工作区干净"| E{"构建是否有效"}
    C -->|"不一致、有改动或无法识别"| F["停止并保留现场"]
    D --> G["安装锁定依赖并构建"]
    E -->|"缺件或失效"| G
    E -->|"有效"| H["运行该检出的 DSH Web"]
    G --> I["检查宿主、网页与插件产物"]
    I --> H
```

1. **准备入口。** `npm ci` 只安装 CuaAgentRSI 自身所需的依赖，不下载 DSH 仓库。首次 `npm start` 检查 Git、Node.js、项目内 pnpm 和源码配置。准备期间和服务存活期间持有同一实例锁。重复启动提示已有实例，不能并发写入。
2. **取得源码。** 仅从受版本控制的 HTTPS 仓库地址获取指定提交。先在 `vendor/` 内的临时目录初始化独立 Git 检出，按完整 ID 获取并以 detached HEAD 检出全部文件。核对远端、实际 HEAD、项目清单和上游锁文件，再将完整检出移入 `vendor/deepseek-harness/`。不跟随分支更新，不复用个人检出。
3. **安装和构建。** 在 DSH 根目录用项目提供的 pnpm 运行 `pnpm install --frozen-lockfile` 和 `pnpm run build`。依赖安装、构建与 Agent 运行分开传递环境，构建过程不接收模型密钥和个人会话配置。核对源文件未发生意外改动，检查宿主、前端和客户端插件产物。全部成功后原子写入本地构建记录。
4. **运行原生 Web。** 上游使用 `pnpm dsh web` 启动已构建的源码。项目按该提交的启动脚本解析源码 CLI 与加载器绝对路径，传入 `--profile web --patch <配置文件>`。执行时将工作目录设为指定项目的受限副本，避免默认打开 DSH 源码目录。验证宿主和网页资源都取自当前检出，禁止转用全局命令、`npx` 或根项目安装的 DSH 发行包。
5. **正常重启。** 校验仓库来源、提交、受跟踪文件、未跟踪的源码、上游锁文件摘要、Node.js 与 pnpm 版本、平台架构和关键产物摘要。全部吻合时不访问 Git 或包仓库，也不安装和构建。产品配置单独验证。离线复用只保证本机服务可启动，远程模型请求仍需网络。

[原生 Web 配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/bundle/web-app/cordis.patch.yml) 默认监听 `127.0.0.1:3080`。使用 [DSH 生成的登录入口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/bundle/web-app/README.zh.md)，不硬编码端口或增加反向代理。普通日志只记录启动阶段、提交、缓存状态和不含凭据的地址。关闭时回收子进程后释放锁。

## 失败、升级与回退

| 状态 | 处理方式 |
| --- | --- |
| 下载中断、远端不可达或提交不存在 | 标明失败阶段与重试方式。只清理启动器本次创建的临时内容。未验证的源码不进入安装步骤。 |
| 已核验的源码安装失败、构建被中断或产物缺失 | 不标记为可运行。再次启动从本机已确认的源码恢复安装或构建。不得启动残缺或过期产物。 |
| 目标目录来源不明、被替换为符号链接、远端或 HEAD 与受管记录不符、存在本地改动 | 停止并指出路径及原因。保留现场，不自动覆盖、重置或清空。先由用户保存改动或纠正配置。 |
| 两次启动、残留锁或端口冲突 | 核对锁的持有进程并报告占用。不能确认安全时不抢占存活实例，不关闭其他服务。 |
| 显式升级到新提交或 Fork | 普通启动发现版本变化时提示同步。使用 `npm run dsh:sync`，仅在服务已停止且原检出干净、与上次受管记录一致时执行。预先核验新检出，保留旧源码、产物和构建记录，再在目标位置构建新版本。 |
| 同步失败或决定回退 | 失败时恢复原检出和构建记录，明确报告实际生效版本。将项目版本记录恢复到原提交后再启动。演练在 A 和 B 间切换时，验证原生会话可用。若涉及数据格式变更，先在数据副本验证兼容性，不覆盖原数据。 |

升级使用同一实例锁，在替换前持久化同步阶段和备份位置。意外中断后先恢复到可确认的一致状态。若无法确认哪份检出有效则保留两份并报告。回退始终使用对应提交的 DSH 原生 Web，不恢复旧聊天服务。

## 从现有服务迁移

| 当前职责 | 迁移目的地 | 验证重点 |
| --- | --- | --- |
| `web/` 的对话、会话、审批和工具展示 | DSH Web 原生客户端 | 删除旧前端构建依赖后，从浏览器完成完整任务。 |
| `server/` 的聊天 API、事件流和历史，`agent/` 的 Pi 与逐轮 DSH SDK 启动 | DSH Web 宿主、原生会话控制器和存储 | 新会话提交、取消、重连和重启均由 DSH 管理。以真实执行结果判断完成，入队回执不表示任务已经执行。 |
| [模型配置](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/server/config.ts)和[请求参数处理](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/dsh/bridge.mjs) | 首选 [DSH 原生提供方配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/llm/llm-pi-ai/README.zh.md)，必要差异在宿主插件内处理 | 保留现有别名、模型 ID、网关、凭据引用、思考开关、上下文、输出上限和超时。验证实际请求和响应，不把密钥交给网页或工具。 |
| [工作区过滤](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/dsh/workspace.mjs)、[工具策略](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/dsh/guard.mjs)和[命令沙箱](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/dsh/sandbox.mjs) | 受控预设与宿主策略插件，交互使用原生审批 | 核对实际可调用的工具、终端、文件浏览、设置和预设。保留现有六个工具的权限边界，验证五分钟过期、目标复核、并发决定与取消。 |

以上路径指本次修订前的代码。先用隔离样本验证源码构建与原生能力，再移除自建聊天前后端、旧 SDK 路径和相关直接依赖。保留行为测试，更新文档引用。新会话由 DSH 原生管理，使用独立的 `DSH_HOME`，不扫描或迁移旧数据。[上游电脑操作](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/user/guide/computer-use.zh.md)有独立的权限与启用条件，本期不自动扩大权限。原生配置与插件无法满足必要约束时，列出缺口供评审，不恢复旧聊天服务或降低授权要求。

### 如何验证将来能扩展 RSI

下表描述测试插件需要验证的路径，正式版不附带空的 RSI 页面。

| 位置 | 已核对的上游机制 | 本期实验 |
| --- | --- | --- |
| 浏览器 | [客户端模块](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/client/modules/README.zh.md)通过 `dsh.client` 声明扩展。[官方任务页](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/client/ui-schedule/src/client/index.ts)使用 `sidebar.panellist` 注册入口，以相同标识在 `main` 注册页面。 | 在测试配置中加载本项目的独立插件，点击侧栏进入测试页再返回对话。停用后入口消失，无需重新构建 DSH。 |
| 宿主 | [会话查询服务](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/session-query/session-query/README.zh.md)可通过 `ctx.sessionQuery` 读取指定会话的事件。 | 只读取测试任务，按会话、轮次和调用标识核对工具调用、批准决定、实际结果与结束原因。只向测试页返回允许展示的字段。版本信息取自本次运行配置，缺失值标为未知。 |

在合成任务中核对原生事件能覆盖的字段，并列出缺失项。完整 CUA 轨迹还可能需要屏幕观察、动作前后状态和任务环境给出的成功信号，不能仅凭聊天文本或模型自述判定任务成功。

## 后续生产系统和 RSI 引擎如何协作

生产系统和 RSI 引擎都在 CuaAgentRSI 仓库维护。实验运行时使用独立的源码检出、构建目录、会话、桌面和可变记忆。生产服务继续运行已发布版本。以下仅定义后续协作关系。

| 对象 | 负责的内容 |
| --- | --- |
| 生产系统 P | 面向用户运行已发布的 Agent。一个版本记录 CuaAgentRSI 提交、DSH 来源与提交、配置与插件版本、模型或权重引用、推理参数、工具、技能、提示词及记忆策略。数据和凭据与可发布版本分开。 |
| 实验执行环境 | 用指定 Agent 版本和可复现的任务初始状态运行一次任务，返回执行轨迹、结果、耗时与资源用量。对照组与候选组共享任务条件。 |
| RSI 实验管理 | 管理数据集、实验、候选变更与比较结果。先由用户选择数据集和进化对象，后续由策略自动选择。 |
| RSI 引擎 | 根据任务结果与轨迹评分，按选定的进化对象和算法生成候选版本，交由实验管理安排复测。 |
| 进化对象与算法 | 进化对象决定允许修改的部分。算法决定如何生成候选。技能、工具、记忆、提示词、Harness、模型权重和推理框架都可以独立成为对象。SFT、RL 是优化模型的方法，vLLM、SGLang 是推理框架。 |
| 发布 | 记录任务集版本、初始环境、评测规则、基线、候选和差异。独立复测通过后再决定发布。训练和实验进程不能直接改写在线 Agent。 |

**两套系统通过任务和版本协作。** RSI 向执行环境提交 Agent 版本、任务和环境初始状态，取得结果、轨迹引用和资源用量。DSH 特有的会话与工具事件由适配代码转换，评测算法无需依赖网页结构或 DSH 存储格式。优化器输出可独立加载的候选版本。生产系统只加载选定的发布版本。

例如，用户选择固定的表格操作任务集，只允许改进一个技能。RSI 先运行基线并评分，再生成技能候选，在相同初始状态下运行候选，比较留出任务的成功率、耗时和成本。整个实验固定模型与推理框架。若数据集只有录制截图和参考动作，则只能评价相应的离线预测，整项任务成功率需要可重置且能验证终态的执行环境。
