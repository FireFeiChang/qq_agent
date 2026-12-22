# QQ Agent（原版 + DSH 插件版）

本仓库包含两个版本：

| 路径 | 版本 | 说明 |
| --- | --- | --- |
| [`original/`](original/) | 原版 | QQ Agent 0.4.0 完整源码（上游 [K0nd1us/QQ-agent](https://github.com/K0nd1us/QQ-agent)，MIT）。独立运行，Electron 桌面应用 + 无头入口 `node src/server.js`。 |
| [`dsh-plugin/`](dsh-plugin/) | DSH 插件版 | `@local/dsh-qqagent`：在 DeepSeek Harness（DSH）左侧栏提供原生面板，起停/监听/配置本地 QQ Agent，不自带也不复制核心代码。 |
| [`extensions/`](extensions/) | 扩展包 | 个人整理的原版扩展：24 个插件 + 15 个 Skill，清单见 [`extensions/doc/extensions.md`](extensions/doc/extensions.md)。 |

## 原版（original/）

- 环境：Windows、Node.js（见 `original/package.json` 的 `engines`）；桌面壳为 Electron 33。
- 安装：`cd original && npm install`
- 运行：双击 `original/启动QQ机器人.bat`，或 `cd original && npm start`。
- 需要自备便携 QQ、SnowLuma 与模型 API Key；在控制台/配置中填写，仓库内不包含这些内容。
- 使用说明见 `original/README.md` 与 `original/doc/`。
- 数据默认在 `original/data/`（可用 `QQ_AGENT_DATA_DIR` 覆盖），已被忽略，不随仓库分发。

## DSH 插件版（dsh-plugin/）

- 通过 DSH 的 `webServer` 代理 QQ Agent 的私有 HTTP API，把页面挂到 DSH 左侧栏；核心以 `node src/server.js` 无头运行。
- **默认路径约定**：插件与 `original/` 同级（默认 `projectDir = <插件目录>/../original`），数据目录默认 `<projectDir>/data`。可用 cordis 配置的 `projectDir` / `dataDir`，或环境变量 `QQ_AGENT_PROJECT_DIR` / `QQ_AGENT_DATA_DIR` 覆盖。
- 安装步骤、配置项与面板功能见 [`dsh-plugin/README.md`](dsh-plugin/README.md) 与 [`dsh-plugin/cordis.patch.yml`](dsh-plugin/cordis.patch.yml)。
- 注意：原版与 DSH 版不要同时启动（会争抢端口/QQ 连接）；与 SurfCore 共用同一 SnowLuma/QQ 号时，插件检测到 SurfCore 桥接会默认拒绝启动，避免双回复。

## 扩展包（extensions/）

- 安装：把 `extensions/plugins/*` 复制到 `<QQ Agent>/plugins/`，`extensions/skills/*` 复制到 `<QQ Agent>/skills/`，重启 QQ Agent。
- 详细说明、隐私提示与已知路径依赖见 [`extensions/README.md`](extensions/README.md)。
- `her-inner`（插件）会在首次启动时自动生成/维护 `ui/ui.js` 并向 `ui/index.html` 注入页签；它与其他扩展产生的状态文件（如 `state.json`）属于个人数据，请勿提交或分享。

## 整理说明

- **原版**：`original/` 为上游 `0.4.0` 受版本控制文件的干净快照（149 个文件），不含 `node_modules`、`runtime`、`snowluma`、`data` 及本机配置。
- **DSH 插件**：仅保留运行所需文件（`index.js`、`client.js`、`package.json`、`cordis.patch.yml`、`icon.svg`、`locale/`、`README.md`），已移除个人绝对路径，改为相对布局 + 配置/环境变量覆盖。
- **扩展包**：已拉平嵌套目录、移除重复副本（`daily-diary_1`、`meme-taste_1`、`qq-self_1`、`smart-image_1`）与旧版 `reply-meme` 1.0.1，保留 1.2.0；移除运行数据/备份文件；修复两个乱码附件名。共 24 插件 + 15 Skill。
- 仓库不包含任何 API Key、Token、QQ 登录态或聊天/记忆数据。

## 许可与致谢

- 原版基于 [K0nd1us/QQ-agent](https://github.com/K0nd1us/QQ-agent)，MIT 许可，见 `original/LICENSE`。
- 各扩展的作者与来源见其 `plugin.json` / `skill.json` 清单；使用或再分发前请遵守对应扩展的授权并保护隐私。

## 免责声明

本项目仅供学习与个人自动化研究使用。QQ 自动化可能触发平台风控，使用风险由使用者自行承担；请遵守当地法律法规与平台规则。
