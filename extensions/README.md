# QQ Agent 扩展包

共 **39 个扩展**：**24 个插件**（确定性型，放 `plugins/`）+ **15 个 Skill**（LLM 型，放 `skills/`）。
完整清单（功能、版本、作者、分类）见 [`doc/extensions.md`](doc/extensions.md)。

## 安装

1. 将 `plugins/` 下的扩展目录复制到 QQ Agent 根目录的 `plugins/`；
2. 将 `skills/` 下的扩展目录复制到 QQ Agent 根目录的 `skills/`；
3. 重启 QQ Agent（部分扩展需要在其 `plugin.json` 中启用对应 provider/hook）。

插件与 Skill 放错目录会静默失效；开发说明见原版文档 [`original/doc/extend_development/`](../original/doc/extend_development/)。

## 关于 her-inner

`plugins/her-inner` 会在 QQ Agent 启动时自动把它的界面注入原控制台 `ui/index.html`，并维护 `ui/ui.js` 与 `state.json`。本仓库只带插件本体与 `ui/ui.js`；`state.json` 属于个人数据，不在仓库中，首次运行会自动生成。

## 已知的本机路径依赖

以下两个扩展保留了作者本机的绝对路径，若你的目录结构不同请自行修改（代码里均有清晰常量）：

- `plugins/friend-gate/watcher.cjs`：SnowLuma 日志候选中包含 `D:\QQagnet\QQ Agent\resources\app\snowluma\logs`；同时会先尝试相对路径（`../../snowluma/logs` 等），一般无需修改。
- `skills/agent-reach/index.js`：`AGENT_REACH_EXE` 硬编码为 `D:\qqagent\ai-skills\venv\Scripts\agent-reach.exe`，需要按你的 Python 环境安装 `agent-reach` 并改此路径。

## 隐私与数据

这些扩展会读写 QQ 消息、好友/群信息、记忆、表情库等本地数据；部分扩展会调用外部模型或网络服务。安装前请阅读各扩展的 `README.md` 与 `plugin.json` / `skill.json`。任何运行时生成的数据（`data/`、`state.json`、缓存、日志）都不应提交或公开分享。
