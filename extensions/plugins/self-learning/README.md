# 自主学习（self-learning）

给 QQ Agent 加一层"越聊越像这个群"的本地学习能力。思路参考 AstrBot 插件
[`astrbot_plugin_self_learning`](https://github.com/NickCharlie/astrbot_plugin_self_learning)，
但这是**为 QQ Agent 重新实现的本地统计版**：不依赖 AstrBot、不跑 Python、不连数据库、
不额外调用模型，也没有改写人格的审查链路。

> 为什么不能直接装原插件：原插件是 AstrBot 专用的 Python 插件（要求 AstrBot ≥ 4.11.4），
> 靠 AstrBot 的 `on_message` / `on_llm_request` 钩子工作；QQ Agent 是 Node/Electron 应用，
> 插件是 `plugin.json` + JS 钩子体系，两者运行时不兼容。本插件用 QQ Agent 自己的
> `before-context` / `before-llm-messages` 钩子实现了其中三块核心能力。

## 它做什么

| 能力 | 做法 | 用在哪 |
| --- | --- | --- |
| 对话范例学习 | 从本机存档里找「群友消息 → 我实际回复」的成对样本 | 每次请求前按语义重叠挑最相关的 3 条注入，学语气/长度/用词 |
| 群黑话与高频词 | 本地字符 n-gram + ICU 分词去噪，统计出现次数和用过的人数 | 注入前 8 个词 + 短例句，帮模型听懂梗 |
| 社交关系统计 | 按 QQ 号统计发言条数、一起聊过的轮数、最近活跃时间 | 注入互动最多的 5 个人，让称呼和亲近程度更自然 |

### 怎么判"黑话"（不联网、不猜含义）

1. 中文按 2~4 字滑窗取候选；
2. 用系统 ICU 分词当"常用词检测器"——能整词认出的（更新/估计/家长/世界）不当黑话；
   分词器切成碎片的（绝绝子 → 绝/绝/子、亚服 → 亚/服）反而是新梗的强信号；
3. 用虚词边界过滤跨词碎片（"这个""真的""太草了"这类会被挡掉）；
4. 最后看频次与人数门槛：默认至少出现 3 次、至少 2 个人用过。

所以它偏保守：宁可少学，也不把普通词塞进提示词。觉得太灵敏/太迟钝，调
`minTermCount` / `minTermUsers`。

## 安装与确认

插件已经在：

```
<QQ Agent 安装目录>/resources/app/plugins/self-learning/
├─ plugin.json     清单（默认启用，设置页可调）
├─ index.js        钩子实现
├─ README.md       本文件
└─ _test.mjs       离线自测（不影响运行）
```

QQ Agent 默认开启扩展热重载（`config.extensions.hotReload`），如果程序正在运行，
放进目录后几秒内会自动加载；否则下次启动生效。

确认方式：

1. 打开 QQ Agent 控制台 →「插件」页，应看到 **自主学习 v1.0.0**，状态为已启用；
2. 点它的「设置」按钮，能看到下面那组开关；
3. 控制台日志出现：`[skill:self-learning] 自主学习已加载（本地统计版 v1.0.0）...`；
4. 正常聊几轮后，`<数据目录>/self-learning/group_<群号>.json` 会生成并增长
   （数据目录默认是 QQ Agent 安装目录下的 `data/`）。

想临时停用：在「插件」页关掉开关即可，钩子会整体停跑，数据保留。
想清空学习成果：退出程序后删除 `data/self-learning/` 整个目录，下次启动重新学。

## 设置项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `groupsOnly` | 开 | 只学群聊。私聊内容不落盘，避免串味 |
| `learnExamples` | 开 | 记录「群友 → 我」成对范例 |
| `learnJargon` | 开 | 统计黑话/高频词 |
| `learnSocial` | 开 | 统计群友互动 |
| `injectExamples` | 开 | 注入最相关的范例 |
| `injectJargon` | 开 | 注入黑话 |
| `injectSocial` | 开 | 注入社交关系 |
| `maxExamples` | 3 | 最多注入几条范例（1~8） |
| `maxJargon` | 8 | 最多注入几个黑话（0~30） |
| `maxSocial` | 5 | 最多注入几个群友（0~15） |
| `minTermCount` | 3 | 词至少出现几次才算黑话 |
| `minTermUsers` | 2 | 至少几个人用过 |
| `excludeTerms` | 空 | 排除词，逗号/换行分隔 |
| `maxPairsPerChat` | 300 | 每会话范例上限 |
| `exampleMaxAgeDays` | 30 | 超过天数的范例不再注入 |
| `maxBlockChars` | 1600 | 注入内容总字数上限 |
| `verbose` | 关 | 控制台打印每次注入长度 |

注入预算：默认最多约 1600 字符（≈900~1000 token），加在用户提示的
【当前时间】之前。没有学到东西时**一个字符都不加**，新群/刚装好不会凭空多开销。

## 它不会做什么

- **不改聊天存档**：只读 `ChatStore`，自己的学习数据另存一份。
- **不改配置/人设**：不写 `config.json`，不碰 `persona`。原插件的"人格演化审查"
  需要 AstrBot 的审查队列与回滚机制，QQ Agent 没有对应设施，硬改人设风险太大，
  所以这一块没有实现。
- **不发消息、不联网、不调模型**：全部是本地字符串统计，失败时静默跳过。
- **不处理私聊**（默认）：`groupsOnly` 关闭后才会学私聊。
- **不保证学到的是"正确含义"**：黑话只按上下文出现频率统计，不推断释义；
  提示词里也明确写了"结合上下文理解，不要生硬解释"。

## 自测

```powershell
node "D:\AI\QQ Agent\resources\app\plugins\self-learning\_test.mjs"
```

覆盖：范例配对、跨运行 pending 配对、黑话门槛、注入位置（在【当前时间】之前）、
私聊不落盘、加载器可正常加载。测试只写临时目录，结束自动清理。

## 数据格式（排查用）

`data/self-learning/<group_群号>.json`：

```json
{
  "chatKey": "group:123456",
  "cursor": 1234,                 // 已处理到的存档 id
  "pairs": [{ "u": "QQ号", "un": "群名片", "user": "群友原话", "bot": ["我的回复"], "at": 0 }],
  "terms": { "绝绝子": { "c": 9, "u": { "QQ号": 3 }, "s": [{ "name": "张三", "text": "例句" }] } },
  "users": { "QQ号": { "n": 20, "pairs": 5, "last": 0, "name": "群名片" } },
  "pending": [{ "text": "还没等到回复的消息", "ts": 0 }]
}
```

`cursor` 丢失或想重学：删掉该文件即可（会重新扫最近 300 条存档）。

## 变更记录

**v1.0.1（2026-10-21）**
- 修复群聊回复偶发 400：`Failed to parse the request body as JSON:
  messages[1].content: unexpected end of hex escape`。
  原因是范例/黑话按 120/150/70 字截断时可能切在 emoji 的 UTF-16 代理对中间，
  产生孤立代理项；DeepSeek 的 JSON 解析器遇到它会直接拒绝整条请求。
  现在 `truncate()` 会避开代理对边界，注入前整段 content 再过一遍
  `String.prototype.toWellFormed()`，读写学习数据时也会清洗旧样本。
- 版本号 1.0.1；学习数据格式不变。

**v1.0.0** 首次实现：对话范例、黑话/高频词、社交关系，两个钩子 + 设置页。

## 许可

本目录代码为 QQ Agent 的新实现，随 QQ Agent 使用；产品思路来自 AGPL-3.0 的
`astrbot_plugin_self_learning`，未复制其代码。
