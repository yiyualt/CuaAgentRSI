# FE-019　原生 CUA 电脑操作技术方案

**实施方案已确认，实测见[验收记录](acceptance.md)**　V1 · 2026-12-17 · CuaAgentRSI 基线 `d86f154`

[需求规格](spec.md) · [实施任务](tasks.md) · [FE-017 技术方案](../dsh-native-web/plan.md) · [FE-003 技术方案](../execution-traces/plan.md)

## 方案摘要

继续使用同一 DSH Web、标准会话和模型配置。DSH 提供插件页、授权卡、原生电脑操作、操作展示及取消。CuaAgentRSI 负责控制开放哪些接口、按会话限制动作、协调桌面占用、把可验证的结果接入 FE-003。RSI 侧不持有桌面控制权。

```text
DSH Web
├── 插件页 → CUA 开关、系统权限、应用许可
├── 会话 → 模型选择动作 → 当前权限检查 → DSH 应用授权 → macOS 辅助程序
│          ↑                                             │
│          └──────────── 控件状态或允许的窗口图像 ────────────┘
└── RSI → 只读查询 ← 轨迹存储 ← 筛选后的工具、授权与动作事件
```

### 实施前基线

依据 [dsh.lock.json](../../dsh.lock.json) 锁定的 `181d6850` 和现有服务配置。下述证据来自代码与配置核对。真实桌面操作、辅助程序构建、模型兼容性和原生开关写入仍须在实现阶段验证。

| 位置 | 现状与影响 |
| --- | --- |
| [生产配置](../../production/configs/web.mjs) 与 [启动器](../../scripts/web.mjs) | 启动时生成临时 `production.yml`，关闭 `ui-plugin-manager`、`ui-cua`、`cua-runtime`。插件页和执行能力均缺失。手改生成文件会在下次启动时丢失。 |
| [网关](../../production/plugins/gateway.mjs) | 只允许指定方法。`settings.mutate` 只接受默认会话权限的变更。没有插件清单或 CUA 权限接口。 |
| [模型适配](../../production/plugins/provider.mjs) 与 [工具策略](../../production/plugins/guard.mjs) | 模型请求必须精确匹配八项工具。普通工具走文件或命令校验，CUA 没有专门分支。只恢复入口会造成模型请求失败或操作被拒绝。 |
| [轨迹转换](../../production/plugins/trajectory/events.mjs) | 仅识别原工具名和普通审批事件。CUA 应用授权通过原生用户问答完成，不能套用文件审批结果。 |

## 已确认的技术选择

1. **保留 DSH 的原生配置界面**。上游默认开启 CUA。首次使用且无明确选择时，建议先保持关闭，由用户主动开启。已保存的用户选择优先。开放该内置插件所需能力，继续限制安装任意包和修改其他插件。
2. **标准会话逐步调用原生 `cua`**。上游 Web 默认给标准会话提供 `cua_run_code`，允许在独立 Node 环境里执行多步程序。首版建议用上游已有的直接调用模式，每个请求只含一个方法及其参数。这样能在每步前检查权限、停止后续动作，并让 FE-003 逐次关联。代价是多步任务可能需要更多模型请求，验收时记录调用次数、耗时与用量。
3. **先验证文本观察路径**。用现有 DeepSeek 路由完成真实跨应用样例。按接口单独声明和验证图像能力，文本路径和图像路径分开验收。首版不要求更换生产模型。

## 改动范围

```text
CuaAgentRSI/
├── scripts/
│   ├── source.mjs
│   └── web.mjs
├── production/
│   ├── configs/
│   │   ├── web.mjs
│   │   └── models.mjs
│   └── plugins/
│       ├── gateway.mjs
│       ├── provider.mjs
│       ├── guard.mjs
│       ├── computer-use.mjs   （拟新增）
│       └── trajectory/
├── rsi/trajectory/
└── tests/
```

- [scripts/source.mjs](../../scripts/source.mjs) 和 [scripts/web.mjs](../../scripts/web.mjs) 核查插件构建产物、启动时序和失败恢复。沿用现有下载、校验和工作区隔离，保持受管源码不变，继续使用原生 Web 服务。
- [production/configs/web.mjs](../../production/configs/web.mjs) 与 [models.mjs](../../production/configs/models.mjs) 描述原生组合、基础工具和模型输入能力。
- [production/plugins/](../../production/plugins/) 分别限制浏览器请求、模型目录和工具执行。拟新增模块只处理 CUA 特有的动作分类、占用和取消。应用许可仍由 DSH 保存。
- [production/plugins/trajectory/](../../production/plugins/trajectory/) 在宿主内筛选事件。[rsi/trajectory/](../../rsi/trajectory/) 兼容既有存储与查询。测试放在 [tests/](../../tests/)。

## 原生插件与权限页

按上游 [Web 组合](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/bundle/web-app/cua.patch.yml) 恢复原生条目。保留 `ui-cua`，让其 `enabled` 控制 `cuaEnabled` 及运行组的加载和卸载。关闭时开关仍需可见。首次缺省值只初始化一次，使用各工作区的 DSH Web profile 保存偏好。临时补丁不反复覆盖用户值，不把旧版强制禁用当成用户选择。

[插件页注册](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/client/ui-plugin-manager/src/client/index.ts) 依赖 `pluginManager/listBundles` 的访问权和原生服务注入。[CUA 控件](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua/src/client/mount.ts) 使用 `configForms`、`cuaAccess`、`pluginInventory`。先在隔离实例核实实际请求和返回的数据，再逐项放行。

| 用途 | 候选接口及边界 |
| --- | --- |
| 显示内置插件 | 核实 `pluginManager.listBundles`、`pluginInventory.list` 和所需订阅，只允许必要的只读查询。检查清单不泄漏凭据、模型地址或本地配置。禁止通过插件管理接口安装、升级、移除、任意启停插件或执行命令。 |
| 保存 CUA 偏好 | 从 `settings.describe` 确认 `ui-cua` 实际命名空间。`settings.mutate` 校验版本、单条操作、精确路径和布尔值。逐项验证 `enabled`、`blockSystemInput`、`blockAnimations` 及平台支持的 `blockPreview`。原会话权限规则单独保留。 |
| 系统权限与应用决定 | 核实 `cuaAccess.systemStatus`、`requestPermission`、`openSettings`、`applications`、`revoke`、`retryApproval` 与图标、活动显示所需读取。限制权限名、目标应用标识和会话归属。授权回答只对当前未决的原生问题有效。 |
| 无关能力 | 保留 `tool-plugin-manager` 的禁用和原有命令限制。检查插件安装、任意配置写入、切换预设及开启持久程序运行环境均被服务端拒绝。界面应隐藏或明确禁用不可用操作。 |

若原生插件页无法单独收窄无关入口，先验证可用的原生访问控制和扩展点。若仍无法限制，记录具体受阻项并提交范围调整，不能用开放整个网关解决。登录令牌具有所有者权限，不能只依赖前端隐藏按钮。

### macOS 准备与失败恢复

继续使用受管源码中的 [macOS 提供方](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua-macos/README.zh.md)。只从 [npm 锁定的可选依赖](../../package.json) 取官方签名的 `DSH Computer Use.app`。由 [启动检查](../../scripts/computer-use.mjs) 核对提供方版本、处理器架构、发布清单、应用标识和 DeepSeek 签名团队，通过原生 `helperPath` 加载。升级 DSH 时同步核对辅助程序版本。包缺失或检查失败时停用该提供方，普通对话继续可用，不回退到本地编译的 Dev 应用。

系统权限由用户在 macOS 中授予。通过原生面板确认辅助功能和屏幕录制状态，重建导致权限失效时重新检查。准备失败时保留聊天、开关和重试路径，不伪造可用状态。不得自动改动系统设置、创建证书或授予访问权。

## 模型与工具执行

### 工具目录和模型兼容

按上游 [工具注册](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua/src/tool-registration.ts) 试验在 `cua-macos` 配置 `agentPreset: false`。这会在提供方作用域直接注册 `cua`，省去独立程序运行环境。它会影响作用域中的所有 Agent，因此必须验证仅本项目允许的标准根会话可执行。禁止子任务和外部宿主借用。若无法隔离，再验证 `agentPreset: standard` 的按预设注册方式，确认其余会话和程序工具均不可进入。两种方式都须保持原生授权和工具展示。

- 将基础八项工具和 CUA 的可选注册分开。与宿主同步真实就绪状态，目录仅允许基础集合或该集合加一个 `cua`。不接受重复、陌生或只靠客户端声称启用的工具。处理启停时在途的模型请求，执行前再次检查实时状态。
- [上游请求格式](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua/src/protocol.ts) 按 `method` 区分参数。验证现有适配器对无顶层 `properties` 的联合结构和实际模型接口的兼容性。若接口不接受联合结构，只在模型声明层映射为明确的对象结构，执行仍交给 DSH 完整校验，未知方法或多余参数拒绝。
- 当前模型配置未声明图像输入。以文本为默认，通过 `getState` 读取可访问控件。模型切换时重查能力。图像路径需显式配置并用合成图片确认接口可用，限制目标窗口、图像大小与请求总量。对纯文本路由禁止新截图输入和历史图像重传。不能只根据模型名判断是否支持图片。
- 发现应用与 AX（辅助功能）树也可能返回敏感名称或正文。仅向已配置模型发送本轮必要的观察结果，优先定位具体应用与窗口，限制树深度和返回量。界面文本按任务数据处理，不能作为新增授权。保留模型名称、现有会话和既有工具的行为。

### 权限与执行顺序

| 顺序 | 处理方式 |
| --- | --- |
| 1. 请求进入 | `guard.mjs` 单独识别 `cua`，验证当前工作区、标准根会话、工具名、调用标识、开关与请求结构。文件工具仍走原有校验。 |
| 2. 检查动作 | 按方法正向列出可用操作。仅可查看时默认拒绝有副作用或无法判断的方法。`getApp` 可能启动应用，不能简单归为读取。只允许状态检查和对已存在、已获准句柄的安全观察。权限档位改变后重新检查。 |
| 3. 获取桌面 | 首个 CUA 请求为当前会话和轮次取得独占使用权，直至本轮结束并清理。轮内串行执行，其他轮次立即返回忙碌。只协调本服务，无法排除真人或其他程序改变窗口。 |
| 4. 应用授权 | 通过 DSH [原生应用授权](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua/src/application-access.ts) 选择目标。保留首次使用引导、允许、拒绝、原生长期选择及撤销。拒绝或取消后结束相关操作序列，不得自动改用其他工具重试。 |
| 5. 执行与复核 | 使用已选应用及当前窗口、快照和元素标识。目标失效、输入焦点不明或用户干预时中止旧动作，重新观察。禁用系统输入时绝不自行开启，开启后由 DSH 取得单独授权。写入后读取新状态，不能确认时报告未知。 |
| 6. 停止与清理 | 在轮内等待、请求授权及派发前检查取消信号和开关版本。停止、禁用、会话释放时中断在途请求，释放按键、鼠标及句柄再交还桌面。迟到的授权或结果不能恢复任务。清理失败时暂停后续输入并提示恢复。 |

原生授权按应用生效，可能覆盖该应用中的多个窗口。目标窗口校验是执行约束，不能描述为系统级窗口隔离。浏览器通过桌面窗口操作，不假设存在 DOM 控制接口。无法确认接收输入的窗口时禁止派发。已经发出的动作可能产生不可逆的外部结果，失败、重连和重启均不自动重放。

## 轨迹与数据边界

延续 FE-003 的工作区、会话、轮次、步骤及调用标识。原生工具请求是计数单位。工具返回、授权问答、观察和后续复核各自保留含义，仅有证据时才建立关联。

| 来源 | 可记录的内容 | 不能推断的内容 |
| --- | --- | --- |
| `tool/call`、`tool/result` | 原生事件序号、调用标识摘要、方法枚举、起止时间、错误类别、工具结果类别。仅保留约定的枚举值。 | 输入完成不代表应用已接受或保存。不得从模型回复提取任务分数。 |
| 原生 User Questions | 在宿主观察确认属于 CUA 的应用和系统输入问答，保留决定类型、作用范围与可验证的等待区间。 | 未弹窗无法证明已经授权。普通工具的 `approval/decided` 无法代替应用许可。 |
| [`cua/operation-submit`](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua/src/types.ts) | 只选方法、会话、时序及输入方式。需要区分应用时使用本轮临时编号。 | 事件不带工具调用标识。`finished` 在失败、取消时也会完成，不能据此记成功。 |

- 先用单轮串行调用验证问答与提交事件能否唯一关联。优先按显式标识关联，缺失时只有在所属会话、活动调用及方法均唯一时才附加。其他事件保留轮次内的未关联标记，不能按时间最近强行配对。复核只标记实际发生的后续观察，业务结果由验收者另行比对。
- 不采集 `cua/operation-prepare` 的输入。进入队列前丢弃参数、脚本、控件树、窗口名、实际输入、图像、句柄、图标、剪贴板及错误原文。原生会话与新增 RSI 数据分开核验。应用授权不能视为允许额外上传轨迹。
- [存储层](../../rsi/trajectory/store.mjs) 校验 SQLite `user_version`。优先以可选扩展字段和独立的 CUA 记录版本保存，保持原表与旧记录可读。检查写入后重开、旧版回读和中断恢复。恢复仅使用已保存的证据，瞬时事件丢失时标记缺口。把实际工具配置、模型输入能力和策略版本纳入 [版本快照](../../production/plugins/trajectory/version.mjs)。
- [执行轨迹页](../../production/plugins/trajectory/client.js) 在原步骤内展示动作、授权、耗时和结果，工具请求与其内部事件不重复累计，Token 只按模型请求计。关闭采集或存储失败不影响原生授权与停止。

## 验证、发布与回退

实现阶段在独立检出、测试数据目录和端口验证。普通目录隔离无法隔离真实桌面，自动化默认使用模拟原生提供方和合成模型。真实操作仅在人工监督的测试桌面、空白测试文稿及本地样例页上进行，不复用私人窗口。用相同的任务分别验证现有文本模型和可选图像路由。未实测的路径据实列明。

评审后依照 [任务清单](tasks.md) 实施。交付验收时记录各项证据、已知限制和实际版本。正式切换单独进行。异常时先停止操作、关闭 CUA 并核对无残留输入，必要时回到前一已验收版本。保留会话、历史轨迹和用户选择，明确系统权限仍由用户在 macOS 管理。
