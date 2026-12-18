# CuaAgentRSI

面向电脑操作智能体（CUA Agent）研发人员的 Python SDK。当前版本可以读取一条预录的计算器轨迹，在 Python 中查看每步动作和截图，或在可选的本地 Playground 中逐步浏览。

示例使用一个独立的测试计算器。安装后可以离线运行，无需 GPU、模型密钥或系统辅助功能权限。当前版本只读取记录，不控制桌面、不调用真实模型，也不执行训练或判分。

## 开始使用

使用 Python 3.10 或更新版本。在仓库根目录创建并激活虚拟环境。以下命令适用于 macOS 和 Linux。

```sh
python3 -m venv .venv
source .venv/bin/activate
```

接下来可以任选一种安装方式。首次安装需要能访问 Python 包源或使用已有的本地缓存。

### 在浏览器中体验

```sh
python -m pip install -e '.[playground]'
cua-rsi playground
```

浏览器自动打开 **Overview**。点击「体验示例」，在 **Quickstart** 点击「运行示例」。选择任意按键查看操作后的截图，最后一步显示 `518`。使用「复制代码」将 Python 示例放进自己的项目中，关闭 Playground 后也能运行。

服务仅监听本机的 `127.0.0.1`，每次启动由系统选择空闲端口。终端会显示访问地址。按 Ctrl+C 停止服务。只想打印地址时运行 `cua-rsi playground --no-browser`。

### 只使用 Python SDK

基础包没有第三方运行依赖。

```sh
python -m pip install -e .
python examples/quickstart.py
```

也可以在任意工作目录运行以下代码。

```python
from cua_rsi import load_example

trace = load_example("calculator")
print(trace.task)
print(len(trace.steps), [step.action for step in trace.steps])
print(trace.result)
```

预期输出

```text
计算 37 × 14
6 ['3', '7', '×', '1', '4', '=']
518
```

`trace.steps` 是按执行顺序排列的步骤。每步的 `action` 是按下的键，`screenshot` 是按键后的 PNG 字节。最终结果来自预录数据。`load_example` 只接受内置示例名，未知名称抛出 `ValueError`，资源缺失或格式不完整抛出 `cua_rsi.TraceError`。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 找不到 `cua-rsi` 命令 | 确认已激活安装时的虚拟环境，并在仓库根目录执行上面的安装命令。 |
| 提示缺少网页依赖 | 在当前环境中安装 `'.[playground]'`，保留引号。 |
| 浏览器未打开或旧页面无法连接 | 使用当前终端打印的地址。若进程已退出，重新启动并打开新地址。 |
| 预录资源缺失 | 确认检出包含 `src/cua_rsi/samples/calculator/` 中的记录和六张图片，再重新安装。 |

## 开发与测试

```sh
python -m pip install -e '.[playground,test]'
python -m pytest -q -m 'not browser'
python -m playwright install --only-shell chromium
python -m pytest -q
```

浏览器测试需要先安装 Chromium。测试使用本地数据和回环网络。要重新录制样例，可运行 `python tests/record_example.py`，脚本在独立浏览器中打开 [测试计算器](tests/fixtures/calculator.html)，写入六张截图和对应的轨迹记录。运行前请确认要替换内置样例。

[需求规格](docs/specs/sdk-playground/spec.md) · [技术方案](docs/specs/sdk-playground/plan.md) · [实施任务](docs/specs/sdk-playground/tasks.md)
