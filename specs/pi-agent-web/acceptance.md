# CuaAgentRSI V0 验收记录

2026-12-15 · [需求规格](spec.md) · [技术方案](plan.md) · [实施任务](tasks.md)

## 结果

在 macOS arm64、Node.js 22.23.1、npm 10.9.8 上从干净目录安装验证。Pi SDK 固定为 1.6.0。模型联调使用本机 MLX-LM 0.32.2 和 Qwen3-1.7B-4bit。

| 检查 | 结果 |
| --- | --- |
| `npm ci` | 通过，按锁文件安装 |
| `npm run typecheck`、`npm run build` | 通过。Rollup 忽略了 Zod 依赖中两处优化注释，构建产物可运行 |
| `npm test` | 11 项通过，覆盖真实 Pi 会话、文件权限、执行状态与进程恢复 |
| `npm run test:browser` | 5 项通过，覆盖 Chromium 桌面和 390 × 844 移动视口 |
| `npm audit` | 验收时未报告已知漏洞 |
| `npm run dev`、`npm start` | 均从网页调用本机真实模型，完成文件问答 |

自动化测试用 [本机测试服务](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/fixture.ts) 生成可控的模型响应。Pi SDK、工具、后端和浏览器均实际运行。真实模型演示单独执行，不使用测试服务。

## 场景覆盖

| 编号 | 验证结果 | 证据 |
| --- | --- | --- |
| AC1 | 无配置时引导配置并禁止发送。配置后真实 Pi 可以回答 | [浏览器测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/web.spec.ts) 和下方演示 |
| AC2 | Alpha 切换到 Beta 后保留上下文。未知模型不会收到请求 | [服务测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/service.test.ts) |
| AC3 | 分段文字和四次工具调用顺序正确，最终文字没有重复 | [浏览器测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/web.spec.ts) |
| AC4 | 读取样本成功。缺失文件、上级路径、链接和敏感文件被拒绝 | [工具测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/workspace.test.ts)、[服务测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/service.test.ts) |
| AC5 | 重复请求返回同一执行。流式生成中和工具开始时均可停止，迟到的结束事件不改写状态 | [服务测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/service.test.ts) |
| AC6 | 上游中断后保留首段文字，页面显示失败并可再次发送 | [浏览器测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/web.spec.ts) |
| AC7 | 新会话的模型请求不包含旧会话标记。重启后旧会话可继续，损坏的 Pi 文件保留原样 | [服务测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/service.test.ts) 和下方演示 |
| AC8 | 刷新与连接被强制断开后都能补齐文字。模型请求计数各为一次 | [浏览器测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/web.spec.ts) |
| AC9 | 在模型输出首段后强制终止服务进程，重启保留已写事件并标为中断，模型未被再次调用 | [进程测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/interruption.test.ts)、[服务测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/service.test.ts) |
| AC10 | 检查浏览器请求与响应、本机事件、Pi 会话文件和服务输出，未发现测试密钥。跨站请求和非法参数被拒绝 | [服务测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/service.test.ts)、[工具测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/workspace.test.ts)、[浏览器测试](https://github.com/yiyualt/CuaAgentRSI/blob/f0ec726d6404064392f6aabb317ea1de82c9a4fb/tests/web.spec.ts) |

## 真实模型演示

在本机启动应用，将工作目录设为独立测试目录。只开放 `list_workspace`、`read_text`。测试目录的 `README.md` 仅含下面两行，两个测试值均未出现在用户提问中。

```text
Use: npm run quartz-7513
Required environment variable: LAGOON_314
```

1. 在会话 A 让 Pi 读取 README 并回答启动命令。页面显示 `read_text`，展开后两行内容与样本一致，回答包含 `npm run quartz-7513`。
2. 刷新网页后追问所需的环境变量，返回 `LAGOON_314`。
3. 新建会话 B，发送长任务后点击停止，出现「已停止」。在 B 再次询问启动方式，成功读取并答复。
4. 重启应用服务，打开 A，核对前两轮消息和工具记录。要求合并回答命令和环境变量，模型给出两个正确值，第三轮没有新的工具调用。

## 适用范围

本次验证的是本机单用户、只读工具、OpenAI 兼容的流式接口。没有在实际 SGLang 实例、Windows 或多用户环境上验证。小模型在开放问题中出现过路径选择错误和无依据的推断，文件问答应同时核对工具记录。验收只覆盖交互与执行能力，未评估或实现自进化。
