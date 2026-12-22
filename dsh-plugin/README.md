# @local/dsh-qqagent

在 DSH 左侧栏给本地 QQ-agent 项目配一个原生面板：启动/停止、看监听与日志、改配置、跑自检。
不是 iframe 嵌地址——面板直接调项目自己的 HTTP API，数据留在项目自己的数据目录里。

## 仓库布局

本仓库同时包含原版与 DSH 插件版：

| 位置 | 内容 |
| --- | --- |
| `original/` | QQ Agent 原版（可独立运行） |
| `dsh-plugin/` | DSH 插件版（即本目录） |
| `extensions/` | 原版用的扩展包（plugins / skills） |

## 代码与数据是分开的

插件默认假定它与 `original/` 同级：

- QQ-agent 代码：`<插件目录>/../original`（可通过配置 `projectDir` 或环境变量 `QQ_AGENT_PROJECT_DIR` 覆盖）
- 本体数据（会话/记忆/表情/用量/配置）：默认 `<projectDir>/data`（可通过配置 `dataDir` 或环境变量 `QQ_AGENT_DATA_DIR` 覆盖）

数据目录默认不在代码树内（`original/.gitignore` 已忽略 `data/`），所以：升级或重新 clone 代码不会动数据；反过来清数据也不会碰代码。

核心进程用 `QQ_AGENT_DATA_DIR` 环境变量指向数据目录（项目本身支持这个变量），插件在 spawn 时自动注入。

## 安装到 DSH

1. 将整个仓库放在某个目录，保持 `dsh-plugin/` 与 `original/` 同级；或将 `projectDir` 指向你本地的 QQ-agent 目录。
2. 在 DSH 的 profile（`<DSH_HOME>/profiles/<profile>/package.json`）里添加依赖并加入 `dsh.profile.bundles`：

```json
{
  "dependencies": {
    "@local/dsh-qqagent": "link:/path/to/repo/dsh-plugin"
  },
  "dsh": {
    "profile": {
      "bundles": ["...", "@local/dsh-qqagent"]
    }
  }
}
```

3. 安装依赖并重启 DSH，左侧栏会出现 QQ Agent 面板。

## 配置

`cordis.patch.yml` 里的 `config`：

| 键 | 说明 |
| --- | --- |
| `projectDir` | QQ-agent 仓库根（要有 `src/server.js`）；默认 `<插件目录>/../original` |
| `dataDir` | 数据目录；留空则用 `<projectDir>/data` |
| `autoStart` | DSH 起来时是否自动拉起核心（默认关，避免冷启动拖慢） |
| `stopWithHost` | DSH 退出时连带停 core / SnowLuma / 便携 QQ |

环境变量 `QQ_AGENT_PROJECT_DIR` / `QQ_AGENT_DATA_DIR` 会覆盖默认路径（优先级：显式配置 > 环境变量 > 默认值）。

## 面板

- **总览**：核心 / OneBot / SnowLuma / 便携 QQ 四张状态卡，启动·停止·暂停·启动 QQ·启动 SnowLuma·打开原控制台，用量与日志。
- **监听**：SSE 事件流 + 群/好友列表。
- **会话**：左列表右详情；详情含运行事实、系统提示与本次输入（可折叠）、工具调用轨迹（默认收起，点开看入参与返回）、实际发出的消息。
- **存档**：按会话读历史消息，默认最新在上。
- **记忆 / 人设 / 模型 / 技能 / 配置 / 系统**：记忆文件增删改、人设与预览、渠道与测试、技能与工具清单、白名单与节奏、整份配置与重置。

## 与 SurfCore 的关系

SurfCore 也接同一套 SnowLuma（3001/3000）与同一个 QQ 号。两边同时接 QQ 会双回复，
所以核心在跑、且 `:3100`（SurfCore 桥接）可达时，插件默认拒绝启动，只有「仍要启动」才会越过。

## 回滚

```
plugin_manager set_bundle false --target @local/dsh-qqagent
```
