# FE-001　SDK 基础框架与 Playground 技术方案

**V0 · P0 · 已实施 · 待用户验收**

[需求与验收条件](spec.md) · [实施任务](tasks.md)

## 依赖方向

```text
Python 脚本 ──────────────────────┐
                                 ├─ cua_rsi.load_example("calculator") ─ 包内记录和截图
浏览器 ─ 本地 HTTP ─ FastAPI ─────┘
```

由 SDK 负责读取、校验和解析示例。FastAPI 负责把结果转换为网页需要的响应。浏览器只负责发起请求、选择步骤和展示内容。基础 SDK 不导入 Web 包，运行示例时也不访问外部服务。

## 代码布局

```text
CuaAgentRSI/
├── src/
│   ├── cua_rsi/
│   │   ├── __init__.py
│   │   ├── trajectory.py
│   │   └── samples/calculator/
│   └── cua_rsi_playground/
│       ├── cli.py
│       ├── server.py
│       └── static/
├── examples/quickstart.py
├── docs/specs/sdk-playground/
├── tests/
├── pyproject.toml
└── README.md
```

- `src/cua_rsi/` 公开示例读取函数。样例使用独立录制的计算器窗口截图和一份有序记录，去除个人信息，不依赖本机路径。
- `src/cua_rsi_playground/` 提供 CLI、本地服务和静态 HTML、CSS、JavaScript。静态资源随包安装，无需 Node.js 构建或单独启动前端。
- `examples/quickstart.py` 是可执行的最短示例。页面代码和该脚本由一致性测试核对。
- `docs/specs/sdk-playground/` 保留本特性的评审文档。`tests/` 覆盖基础包、服务接口和浏览器流程。
- `pyproject.toml` 定义发行包 `cua-rsi`、入口命令和可选依赖组 `playground`。使用包资源接口读取截图和静态文件，验证 wheel 安装后的行为。`README.md` 列出两条上手路径。

## 最小 SDK 接口

以下为公开用法，字段仅覆盖本期示例。

```python
from cua_rsi import load_example

trace = load_example("calculator")
print(trace.task)
print(len(trace.steps), [step.action for step in trace.steps])
print(trace.result)
```

每个步骤包含动作和操作后的截图，可由 Python 直接取得图片字节。步骤数取自实际记录。SDK 对未知示例、空步骤、缺失图片或不完整结果返回明确错误。示例标识只匹配内置资源，调用者不能指定本机路径。

## 本地服务与页面

| 入口 | 行为 |
| --- | --- |
| `cua-rsi playground` | 按需导入 FastAPI 和 Uvicorn。缺少依赖时提示安装命令。只监听 `127.0.0.1`，由系统分配可用端口，打印实际地址，服务就绪后再打开浏览器。使用 `--no-browser` 可跳过自动打开。 |
| `/` | Overview 简述 SDK 的用途，展示 Python 和 Playground 两种用法，提供 Quickstart 入口。 |
| `/quickstart` | 显示预录说明、运行按钮和可复制的 Python 代码。运行后展示任务、步骤列表、选中步骤的截图和最终结果。 |
| `GET /api/examples/calculator` | 每次请求调用公开 SDK。响应包含任务、来源标识、按顺序排列的动作与截图 URL、最终结果。 |
| `GET /api/examples/calculator/steps/{index}/image` | 返回该步骤对应的 PNG。URL 序号从 1 开始，非法序号返回 404。 |

示例读取耗时短，首版使用同源 HTTP 请求。前端进入加载态时清除旧结果，禁用重复提交。请求或图片加载失败时显示可重试的提示，避免将上一步的截图配给当前动作。服务端向页面返回简短错误信息，详细诊断留在本地终端。

## 验证与取舍

1. 在两个全新环境分别验证基础安装和可选安装。再从 wheel 安装，切换至仓库外目录运行，检查记录、图片和网页资源都已打包。
2. 使用替代测试样例改变动作、步数和结果，检查服务和网页随 SDK 输出变化，避免界面写死答案。测试样例不随正式包分发。
3. 用真实浏览器运行计算器示例，逐步核对图片，模拟断连及恢复，再停止服务，用复制的代码重现输出。

只为预录示例定义必要接口。待后续特性明确外部数据集和训练需求后，再决定通用轨迹格式、训练后端和长任务进度协议。
