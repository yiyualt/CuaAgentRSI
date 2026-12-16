# FE-016　DSH 验收记录

2026-12-17 · macOS 26.5.2，Apple Silicon，Node 24.22.3，npm 11.19.1

[需求规格](spec.md) · [技术方案](plan.md) · [实施任务](tasks.md)

**结论**　FE-016 已验收。真实本地模型和远程网关均完成了浏览器操作，Pi → DSH → Pi 回退演练通过。新会话默认使用 DSH，历史 Pi 会话保留原运行时。

## 发布验证

切换默认值后重新执行 `npm run verify`，类型检查、生产构建、25 项 Node 测试和 6 项 Chromium 测试全部通过。新增[默认运行时测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/workspace.test.ts)覆盖未设置运行时、显式切回 Pi、工作区数据目录不变及无效配置被拒绝。正式服务已验证新建会话返回 DSH，历史 Pi 会话仍可打开和回放，原有会话文件与执行记录的摘要保持不变。

## 先行验证

- T01　在 `78060e3` 的干净目录执行 `npm ci --offline` 和 `npm run verify`，14 项 Node 测试、5 项浏览器测试全部通过。[V0 样本](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/pi-history.test.ts) 的 SHA-256 为 `a3971da77d4532e32ac38d8bd6c4b78984b2ab5e503de22701946bd424e3f52a`。正常加载后字节不变。去掉终态再加载时只追加一次中断记录。
- T02　项目锁定 `@deepseek-ai/dsh`、`dsh-sdk-client`、`dsh-sdk-protocol` 和 `dsh-sandbox-local` 为 `0.3.0-rc.3`。不调用全局 DSH。禁用计划模式后，运行时注册列表、请求头和模型实际收到的工具均为 `bash / edit / glob / grep / read / write`。一次独立探测从开始到首次模型请求前就绪约 830 ms，DSH 进程 RSS 约 242 MiB。合并依赖后的本地模型测试首次采样约 396 MiB。均为单次观测。
- T03　SDK 通知只提供整段消息，故通过 DSH 的 `llm/stream` 转发可见文字。分段端点在 1323 ms 和 2127 ms 到达两段文字，2130 ms 提交整条答案。DSH 默认压缩预留 65536 个词元，超过本地上下文，已按模型预算限制并关闭自动压缩。本地 Qwen 读取随机值后，更换进程和路由仍可续答。后续又验证了真实跨供应方续答。
- T04　文件检索、修改和前台命令均由 DSH 原生工具执行。[策略插件](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/agent/dsh/guard.mjs) 负责询问、分派和文件意图复核。只把与完整预览一致的结果从过滤副本写回。命令使用 DSH 进程管理和定制的 macOS 沙箱。审批测试覆盖缺失编号、排队、拒绝、重复、超时、文件变化和取消。检查脚本无法读取模型凭据、策略文件、受限样本，也不能写入项目副本或连接回环端口。
- T05　分别在生成、审批、命令执行期间停止一个会话，另一会话完成。记录的 DSH 和等待命令 PID 均退出。写入后强制终止宿主进程，再恢复没有第二次写入。结束前没有落盘工具结果时，网页提示核对。

## 两组真实模型

测试使用独立样本和数据目录。README 初始为一行 `npm run serve`，正确启动命令为 `npm start`。测试脚本向隔离临时目录排他创建标记文件并输出 `VALIDATED_401`。下表记录受控验收的结果，网关名称只说明请求和响应字段，未独立核实底层权重。

| 检查 | 本地 MLX-LM，Qwen3-1.7B-4bit | 已配置的远程网关 |
| --- | --- | --- |
| 请求 ID / 回传 ID | `default_model` / `default_model` | `deepseek-v4.1-flash-1214` / `deepseek-v4.1-flash-1214` |
| 传输 | 本机回环 HTTP，测试后已停止 | 明文 HTTP，已显示风险提示，开启高强度思考 |
| 查找、检索、读取 | `glob` → `grep` → `read`，取到 `REF-f30c825d` | 同三种工具，取到 `REF-45f57291` |
| 修改 README | 拒绝、批准一次、再次拒绝。仅分派一次 `edit` | 同样的三次决定，仅分派一次 `edit` |
| 运行测试 | 拒绝后未分派，批准后一次 `bash`，退出码 0，输出标记正确 | 同样的两次决定，退出码 0，输出标记正确 |
| 等待中刷新并停止 | 未分派，授权取消 | 未分派，授权取消 |
| 执行中停止 | 运行等待命令时停止，无遗留进程 | 模型拒绝直接运行 `sleep`。另用耗时 19 秒的 `npm test` 验证，批准分派后停止，重启仍显示已停止，无遗留进程 |
| 重启回放、原会话追问 | 回放 12 轮，无工具续答原标记 | 回放 12 轮，无工具续答原标记 |
| 独立新会话 | 新请求不含旧标记 | 新请求不含旧标记 |

两组 README 的 SHA-256 均从 `40695ed3a83be1b2d5a49ee2cf6d06c315d360c2179bed539230c93c2aef5f14` 变为 `8cbb7683a8418479e5a56881fef18883838fffba7976a98ba5242a0c33ae7d64`。另从 Qwen 会话在网页切换到 DeepSeek，未读文件即返回原标记。两次模型记录分别保留。检查这三组样本的 30 份执行记录，序号连续，每份只有一个终态。应用事件未发现上游密钥、认证头和内部推理字段。

## 自动化与验收条件

用暂存树生成全新目录，执行 `npm ci --offline` 和 `npm run verify`。通过类型检查、生产构建、24 项 Node 测试和 6 项 Chromium 测试。可在具备 Node 和 Chromium 的环境运行 `npm ci`、`npx playwright install chromium`、`npm run verify` 复测。无需提供个人模型凭据。

| 条件 | 结果 | 主要证据 |
| --- | --- | --- |
| AC1、AC2 | 通过 | [网页流式输出](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/dsh.spec.ts)、[模型切换与失败](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/native.test.mjs)、真实跨模型追问 |
| AC3、AC4 | 通过 | 原生工具清单、随机标记、[敏感样本与命令隔离](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/native.test.mjs) |
| AC5、AC6 | 通过 | 两组真实文件差异与退出码、[过期文件和新建文件](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/native.test.mjs) |
| AC7 | 通过 | [一次授权](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/approval.test.mjs)、[双标签及移动视口](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/dsh.spec.ts)、[重启失效](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/runtime.test.ts) |
| AC8、AC9 | 通过 | [并发停止、进程回收及强制退出](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/native.test.mjs)、[去重及游标重连](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/service.test.ts) |
| AC10 | 通过 | [V0 样本](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/pi-history.test.ts)、[双运行时回退和损坏映射](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/runtime.test.ts) |
| AC11 | 通过 | 测试凭据检查、[命令环境](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/native.test.mjs)、[HTTP 来源限制](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/workspace.test.ts)、真实网页传输提示 |
| AC12 | 通过 | 上述两组真实浏览器操作，工具调用、批准与执行分别核对 |

## 发布评审需要知道的限制

- Qwen 在早期试验中曾传入绝对路径、零偏移，或只输出工具调用文本。已把工作目录展示为相对路径，收窄可选参数。最终验收逐步明确指定工具，未验证任意复合指令一次完成的成功率。页面以真实执行记录为准。
- 当前前台命令仅支持具备沙箱的 macOS 和限定命令。副本不含依赖目录和超过 32 KiB 的文件。未验收 Linux 或 Windows 上的命令执行。过滤文件名无法识别普通源码中硬编码的敏感内容。
- 每个 DSH 执行启动一个独立进程。其他会话能并行，启动耗时与内存随环境变化。DSH 自身的受保护会话状态与应用展示记录分开保存，不应公开原生会话目录。
- 真实模型操作在收紧沙箱元数据读取范围前完成。收紧后已在干净安装下复跑包含真实 DSH 和 `npm test` 的自动化测试。未改变模型路由或授权流程。
