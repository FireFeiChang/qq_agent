# her-diary（她的日记）

给 QQ Agent 的机器人一个**自己的日记本**：想写的时候写一条，主人想看就翻最近几条。
不打卡、不总结、不汇报。

> 插件 id 保持 `daily-diary`；目录名可以按你的仓库命名习惯改，但 `plugin.json` 里的 `id` 建议别动（改名会丢配置）。

## 为什么是插件，而不是技能

它是**确定性型**（`plugins/`）：触发靠 `after-response` 钩子 —— 每回完一次话，就是一次"她刚从那段对话里出来"的时机。
**不能做成普通工具**：orchestrator 的 `routeToolsForRun()` 对模型可见的工具是按 id 白名单筛的（`send_message` / `send_sticker` / `send_poke` / `finish` / `web_search` / `web_fetch` 等），插件注册的普通工具**根本不进模型的 function 列表** —— 日志会显示"加载成功"，但模型永远看不见、永远不调用。

## 文件

```
daily-diary/
├─ plugin.json   清单：设置项、configSchema（UI 靠它渲染表单）
└─ index.js      入口：setup / activate / deactivate / hooks / providers
```

数据落在 `<你的 data 目录>/日记/diary.jsonl`，一行一条，纯文本：

```json
{"time":"2026-01-02 23:41","mood":"","content":"……","at":1767368460000,"mode":"short"}
```

能双击打开看、能 `grep`、能手改、备份就是复制一个文件。坏行会被跳过，不会因为一行手改坏了就整个文件读不出来。

## 安装

把 `daily-diary/` 整个目录丢进 QQ Agent 的 `resources/app/plugins/`，然后在技能页点「刷新」（或重启）。
删掉目录再刷新即可卸载，日记文件不受影响。

> 热重载实测：往 `plugins/` 里放文件或覆盖文件后，宿主会自己 `fs.watch` 到并重扫（日志里是「检测到变化：daily-diary，重新扫描…」），一般**不用**重启。

## 两个动作（工具）

| 工具 | 给模型看的描述 | 参数 |
|---|---|---|
| `write_one` | 「想记点什么的时候，往自己的日记本上写一条。想写一两句就一两句，想摊开写一长段也行。」 | `content`（必填）、`mood`（可选，一个词） |
| `recent_diary` | 「看看自己最近写过什么、或者某一天写了什么。」 | `date` / `limit` |

另外给别的模块调用：`diary.status` / `diary.read` / `diary.append` / `diary.consider`。

> 注意：这两个工具在标准路由下通常到不了模型（见上）；它们存在的意义是"被点到名时能用"。真正让她自己写的是钩子。

## 她自己写不写，由她决定

`after-response` 钩子只做两件事：记一下时间、派发一个定时器，**立刻返回**（实测 0ms，绝不拖慢回复）。
约 30 秒后在后台由她自己判断 —— 写，或者**决定不写**（多数时候是不写，这很正常）。

```
她回完话 → 钩子记时间+派发 → 立即返回
              ↓ 约 30 秒后（后台）
           本地闸门（不花 token）：今天写满了吗？距上一条够久吗？最近有人说话吗？
              ↓ 通过
           她自己决定：写 / 不写
```

另有每 `impulseIntervalMinutes` 分钟一次的兜底检查（仅在活跃时段内），防止长时间没人在线时整天一条都没有。

## 长度与写法：两种随机

- `pickMode()` 50/50 掷骰子，结果写进每行的 `mode` 字段：
  - `short` —— 一到三句就收住，像随手丢下的一句话（实测 57~72 字）
  - `long` —— 摊开写一段，四到八句（实测 212~289 字）
- `maxEntryChars`（默认 250）是**软目标**，只当提示词里的参考量；只有写成两倍以上才会请她收一次，收完**照写**。
- **绝不截断**。半句话比空着还伤；也**绝不**因为超了几个字就丢掉整条。
- 想改长短就去改 `lengthInstruction()` 里那两段话，调数字没用（它只是参考量）。

## 设置项

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | 开 | 关掉后不再自己写、也读不到；文件不删 |
| `dir` | 空 | 空 = 数据目录下的 `日记/` |
| `maxPerDay` | 3 | 一天最多几条（只限条数，不规定内容） |
| `minGapMinutes` | 180 | 两条之间至少隔多久 |
| `nothingNewMinutes` | 120 | 多久没人说话就算没什么可写（本地闸门） |
| `impulseEnabled` | 开 | 允许她自己想写就写 |
| `impulseIntervalMinutes` | 120 | 兜底检查间隔，仅活跃时段内 |
| `activeFrom` / `activeTo` | 09:00 / 02:00 | 支持跨零点 |
| `maxEntryChars` | 250 | 单条参考字数（软目标） |
| `maxRead` | 8 | 翻日记默认给几条 |
| `sendEnabled` | 关 | 写好后是否主动发给主人 |
| `sendTo` | 空 | 空 = 主人识别里配的主人；也可填 `private:QQ号` / `group:群号` |
| `model` | 空 | 留空跟主模型；可填便宜模型省钱 |
| `debug` | 关 | 打开后每次检查都打一行日志 |

## 实现要点

- **零侵入**：只用核心既有导出 —— `src/config.js`、`src/llm.js`、`src/onebot.js`、`src/personas.js`，没有改核心任何一行。
- **钩子里绝不 await 慢操作**：`orchestrator.js` 是 `await skillManager.runHook('after-response', …)`，在主流程里跑模型调用会把回复推迟好几秒；所以钩子只派发定时器。
- **`chatCompletion` 的 `overrides` 一给就整体替代 `effectiveApi()`**：只传 `{ timeoutMs }` 会让 `baseUrl` 变成 `undefined`，fetch 直接报 `Invalid URL`。所以只在真指定了专用模型时才构造一份完整的 overrides（含 `resolveApiKey`）。
- **发送没走全局 `SendQueue`**：那条引用在核心进程里，插件拿不到；而 `sender.js` 的注释明确要求插件别绕过它。折中是**只发一条**私聊，用插件自建的 HTTP-only `OneBotClient.sendText`。代价是这条不进聊天存档 —— 这正合意：日记已落盘，不该再被模型当聊天记录复读。
- **不进应用日志**：插件的 `api.log` 就是 `console.log`，只有核心的 `logger.*` 会写 `data/logs/`。想在 UI 里看她的念头检查，把 `debug` 打开。

## 私密信息

插件本身**不含**任何 API Key、Cookie、token 或个人 QQ 号 —— 模型与 OneBot 的连接参数一律在运行期从宿主配置读取（`getConfig()`）。
