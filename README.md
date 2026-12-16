# CuaAgentRSI

CuaAgentRSI 在浏览器中运行 Agent。你可以选择模型、检索项目、查看工具结果，随时停止任务，重启后继续历史会话。新会话默认使用 DSH，文件修改和前台命令需要逐次批准。历史 Pi 会话继续使用 Pi。

V0 通过 [Pi Coding Agent SDK 1.6.0](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md) 直接运行 Pi。无需 Pi CLI、TUI 或 TinyRSI 服务。后续版本计划通过本地 SDK 或远程接口调用 TinyRSI 提供的自进化能力。

## 快速开始

准备 Node.js 24.22.3（支持 `^24.22.3 || >=26.13.1`）、npm 和一个支持流式响应及工具调用的 OpenAI Chat Completions 兼容服务。模型服务由用户提供。仓库锁定 DSH 和 SDK 版本，无需全局安装 DSH。

```sh
git clone https://github.com/yiyualt/CuaAgentRSI.git
cd CuaAgentRSI
npm ci
npm run build
cp models.example.json models.local.json
```

编辑 `models.local.json`。把 `baseUrl` 改为模型服务的 API 根地址，通常以 `/v1` 结尾。把 `model` 改为服务实际提供的模型 ID。可用 `curl http://127.0.0.1:30000/v1/models` 查看示例端口上的 SGLang 模型列表。

```sh
CUA_AGENT_RSI_MODELS="$PWD/models.local.json" WORKSPACE="$PWD" npm start
```

打开 [本机网页](http://127.0.0.1:4317)。选择「阅读 README」，点击发送。展开「读取文件」查看结果摘要，展开「执行记录」核对模型、工具权限与耗时。

- `WORKSPACE` 指定项目目录，默认是启动服务的目录。建议先使用只含示例文件的目录。
- `CUA_AGENT_RSI_MODELS` 指定配置文件路径。省略时仍可启动网页和阅读历史，发送功能会停用。修改配置后重启本机服务。
- `PORT` 默认为 `4317`。服务只监听 `127.0.0.1`。同一组工作目录和数据目录只能启动一个实例。
- 在终端按 `Ctrl+C` 停止服务。运行中的任务会标记为中断。网页里的「停止」只影响当前执行。

## 使用 DSH 和切回 Pi

构建后，在仓库根目录启动服务。将示例路径替换为本机的测试项目目录。

```sh
CUA_AGENT_RSI_MODELS="$PWD/models.local.json" \
  WORKSPACE=/path/to/sample-project npm start
```

新建会话，检查页眉中的「DSH · 逐次授权」。先让它查找并读取 README，再要求修正其中一行。确认文件名、原文和新内容后允许一次。下一次编辑或运行 `npm test` 需要重新确认。只有网页中的授权按钮可以放行，聊天文字不会授予权限。等候超过 5 分钟、停止或重启后请求失效。若出现「结果待核对」，先检查实际文件和测试输出。

停止服务，设置 `CUA_AGENT_RSI_DEFAULT_RUNTIME=pi` 后重启即可切回 Pi。取消该变量或设置为 `dsh` 后重启即可恢复默认值。保持工作目录和数据目录不变，旧会话仍按原运行时继续。遇到 DSH 不可用，先检查 `node -v`，用支持的版本执行 `npm ci` 和 `npm run build`。会话映射丢失时请保留数据目录，从备份恢复。混合记录需要此版本或更新的兼容服务。

## 模型设置

[配置样例](models.example.json) 使用本机 SGLang。也可以在数组中添加其他端点。第一项可用模型为新会话的默认选择。

```json
[
  {
    "id": "local",
    "name": "本机模型",
    "model": "Qwen/Qwen3-1.7B",
    "baseUrl": "http://127.0.0.1:30000/v1"
  },
  {
    "id": "remote",
    "name": "远程模型",
    "model": "your-model-id",
    "baseUrl": "https://your-provider.example/v1",
    "apiKeyEnv": "MY_MODEL_API_KEY"
  }
]
```

`id` 是唯一别名，`name` 显示在网页上。`apiKeyEnv` 只写环境变量名，在启动服务的终端中设置该变量。未设置的模型会被停用。不要把密钥写进配置文件或网页。无认证的本机服务可以省略该字段。

远程服务默认要求 HTTPS。若需要使用一个指定的 HTTP 网关，可在启动服务时设置 `CUA_AGENT_RSI_HTTP_ORIGIN=http://gateway.example:8080`。该值必须与 `baseUrl` 的协议、主机和端口完全匹配，不含路径和末尾斜杠。HTTP 会明文传输密钥、对话和工具结果。删除该变量并重启即可取消例外。

对接使用 DeepSeek 协议的网关时，可在相应模型条目中设置 `"deepseekThinking": true` 开启高强度思考，设置为 `false` 关闭思考。省略该项时沿用服务端默认行为。`timeoutSec` 设置单次模型请求的超时秒数，默认 120。

按实际模型调整 `contextWindow` 与 `maxTokens`，默认值分别为 32768 和 4096。输出上限应小于上下文窗口。当前不自动压缩上下文，长会话超出模型上限时请新建会话。切换模型会保留已有对话，包括已读文件的内容。更换模型服务前请确认这些数据可以发送给新服务。

## 在 Apple Silicon 上复现本地验收

已在本机通过 MLX-LM 验证 [Qwen3-1.7B-4bit](https://huggingface.co/mlx-community/Qwen3-1.7B-4bit)。若已有其他模型服务，可跳过本节。以下命令依赖 `uv`，首次启动会下载模型和 Python 依赖。

```sh
uv run --no-project --python 3.12 --with mlx-lm==0.32.2 mlx_lm.server \
  --host 127.0.0.1 --port 18765 --model mlx-community/Qwen3-1.7B-4bit \
  --chat-template-args '{"enable_thinking":false}' \
  --allowed-origins http://127.0.0.1:18765
```

在另一个终端中按快速开始步骤启动应用，将 `models.local.json` 写成以下内容。`default_model` 是 MLX-LM 启动时所选模型的别名。

```json
[
  {
    "id": "qwen",
    "name": "Qwen3 1.7B",
    "model": "default_model",
    "baseUrl": "http://127.0.0.1:18765/v1",
    "maxTokens": 1024
  }
]
```

## 权限和数据

- 本机单用户使用，没有账号隔离。请勿将端口转发到公网或共享给其他用户。
- Pi 只启用 `list_workspace` 与 `read_text`。目录最多显示 100 项，单个 UTF-8 文件最多读取 32 KiB。拒绝越界、隐藏路径、符号链接、多重硬链接文件和部分常见敏感配置文件。
- DSH 每次执行使用独立进程和过滤后的项目副本。原生 `glob`、`grep`、`read` 可自动执行。跳过上述受限文件、`node_modules`、非文本和大于 32 KiB 的文件。副本上限为 20,000 个条目和 64 MiB 文本。原生 `write`、`edit` 需要授权，限已有目录内的普通文本。只将与预览完全一致的结果写回原项目。项目文件被其他程序改动时请重新申请。
- 原生 `bash` 限 macOS 且要求可用的 `sandbox-exec`。只允许 `npm test`、`npm run test`、`node --test`、`node --version`、`pwd` 和受限的 `sleep`、`printf` 验证命令。每次确认后在只读副本执行，禁止联网，临时文件只写隔离目录，默认 30 秒、最多 60 秒。依赖已安装模块、编译产物或网络的测试可能无法运行。npm 依赖与 Node 位于同一发行目录。请确认项目测试脚本的内容再批准。
- 文件名过滤无法识别所有敏感内容。不要把私密资料或不可信进程可以任意改写的目录作为工作目录。模型服务会收到对话与工具结果，网页展示的工具摘要可能短于发送给模型的原文。
- 服务兼容旧的 `TINYRSI_MODELS` 和 `TINYRSI_DATA`，优先读取 `CUA_AGENT_RSI_MODELS` 和 `CUA_AGENT_RSI_DATA`。如果已有 `~/.tinyrsiagent` 且新目录尚未创建，服务会继续使用原目录。
- `CUA_AGENT_RSI_DATA` 默认为 `~/.cuaagentrsi`，必须位于仓库和工作目录之外。每个工作目录按真实路径的 SHA-256 前 24 位分区。`sessions/` 保存 Pi 上下文，`dsh/` 保存 DSH 的独立会话和模型上下文，`runs/` 保存用户可见事件。原生会话可能包含源代码、工具参数和模型推理数据。请勿公开这些文件。需要清理时先停止服务，备份并删除对应分区。
- 刷新或断开网页不会停止运行。重新连接时补发缺少的事件。服务退出后，未完成的执行会标为中断，不会自动重复推理。历史记录在启动时载入内存，适合本机小规模使用。

## 开发与验证

```text
CuaAgentRSI/
├── specs/     按特性归档的需求、方案、任务与验收记录
├── web/       React 对话界面
├── server/    Fastify 接口、事件流、执行记录与恢复
├── agent/     Pi、DSH 执行器及工具策略
├── shared/    请求、响应、事件的类型与校验
└── tests/     本地模型测试服务、集成与浏览器测试
```

运行 `npm run dev` 同时启动 API 和 [Vite 开发页面](http://127.0.0.1:5173)。开发模式同样读取前述环境变量。不要与同一工作目录的生产实例同时运行。

```sh
npx playwright install chromium
npm run verify
npm audit
```

`npm run verify` 依次执行类型检查、生产构建、Node 测试和 Playwright 浏览器测试。自动测试使用真实 Pi 和 DSH SDK 与可控的本机测试服务，独立于个人模型配置。真实模型验收结果见 [V0 验收记录](specs/pi-agent-web/acceptance.md) 和 [FE-016 验收记录](specs/production-agent/acceptance.md)。

## 设计与评审

每项特性的文档放在 [specs/](specs/) 下的独立目录。文件和目录用描述性名称，版本号和特性编号只写在文档内容中。

| 范围 | 状态 | 需求规格 | 技术方案 | 实施任务 |
| --- | --- | --- | --- | --- |
| V0 · Pi Agent 与 Web 服务 | 已实现 | [spec.md](specs/pi-agent-web/spec.md) | [plan.md](specs/pi-agent-web/plan.md) | [tasks.md](specs/pi-agent-web/tasks.md) |
| FE-016 · 生产级 Agent 与原生工具 | 已验收，新会话默认 DSH | [spec.md](specs/production-agent/spec.md) | [plan.md](specs/production-agent/plan.md) | [tasks.md](specs/production-agent/tasks.md) |
| FE-017 · 复用 DSH 原生 Web 服务与界面 | 待评审 | [spec.md](specs/dsh-native-web/spec.md) | [plan.md](specs/dsh-native-web/plan.md) | [tasks.md](specs/dsh-native-web/tasks.md) |
