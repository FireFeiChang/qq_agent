// 心情签名与空间（确定性型插件 / plugins/mood-qzone）
//
// ── 为什么是插件，不是技能（文档 §0 三问判断法）────────────────────────────
//   ① 触发时机能用 if 描述吗 —— 能：定时器到点 + 在允许时段内 + 今天没超次数
//      + 距上次够久。全是数值和时间比较，不需要理解任何一句人话；
//   ② 漏触发一次的代价 —— 有：用户明确设定了「每天几条、隔多久」，这是死规则，
//      不能交给模型"看心情决定发不发"（技能会被模型忽略，且没有"一定执行"的保证）；
//   ③ 参数从哪来 —— 全部来自插件设置面板（条数、频次、时段、图库地址、词库），
//      不是从群友的话里抠出来的。
//   三问全指向确定性 → 落 plugins/。
//   「写什么内容」这一步借用模型（可关），但**发不发、什么时候发完全由本插件决定**。
//
// ── 它做什么 ──────────────────────────────────────────────────────────────
//   · 定时把机器人自己的 QQ 个性签名改成一句「现在的心情」
//       接口：set_self_longnick   { longNick: string }   （最长 80 字）
//   · 定时发一条 QQ 空间说说（可带图）
//       接口：send_qzone_msg      { content, images?, ugc_right }
//   · 内容两种来源：让模型看着最近的群聊摘要现写 / 只用本地词库（0 token）
//   · 条数、频次、时段、可见范围、图库路径、名字、词库 —— 全部面板可配
//
// ── 数据落在哪（用户要求：与插件 id 同名）─────────────────────────────────
//   data/mood-qzone/
//     ├── words.json    本地词库（首次运行自动生成，随便改，改完即生效）
//     ├── state.json    运行状态：今天发了几条、上次时间、去重记录
//     ├── config.json   当前生效配置的快照（只读；要改请去控制台面板）
//     ├── README.md     这个目录里有什么、怎么改
//     └── gallery/      「本地图库地址」留空时默认从这个文件夹取图
//
// ── 边界与纪律（照项目既有约定）───────────────────────────────────────────
//   · 只读聊天摘要，且只从「发送白名单」的群里取；不读私聊，摘要里不含昵称
//   · 绝不在 plugins/ 目录里写文件（fs.watch 递归监听 → 自激重载），状态全写 DATA_DIR
//   · 任何一步出错只记日志、跳过本轮，绝不影响主流程
//   · 本链路不经过内核会话，所以**不会出现在控制台「用量」页**；插件自己记账，
//     有日志、有每日 token 上限，面板里也能看（moodqzone.status）
//   · deactivate 里必须清掉定时器，否则"关掉了还在推空间"

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, getConfig } from '../../src/config.js';
import { toFileUri } from '../../src/sender.js';

const PLUGIN_ID = 'mood-qzone';
const ROOT_DIR = path.join(DATA_DIR, PLUGIN_ID);
const STATE_FILE = path.join(ROOT_DIR, 'state.json');
const WORDS_FILE = path.join(ROOT_DIR, 'words.json');
const CONFIG_MIRROR = path.join(ROOT_DIR, 'config.json');
const README_FILE = path.join(ROOT_DIR, 'README.md');
const GALLERY_DIR = path.join(ROOT_DIR, 'gallery');

/** QQ 个性签名的硬上限（协议端 longNick 的长度限制）。 */
const MAX_SIGNATURE_CHARS = 80;
/** 说说正文的自我约束长度（QQ 空间本身能更长，写长了不像碎碎念）。 */
const MAX_POST_CHARS = 1000;
const IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp)$/i;
const ACTIVE_HOURS_RE = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/;

/**
 * 出厂默认值。
 * ⚠️ 必须与 plugin.json 的 settings 保持一致（改一处要改两处）——
 * 这里是"插件自己兜底"，面板给的是"用户看到的默认"。
 */
const DEFAULTS = {
  signatureEnabled: true,
  signaturePerDay: 3,
  signatureIntervalMinutes: 240,
  signatureSource: '让 AI 现写',
  qzoneEnabled: true,
  qzonePerDay: 1,
  qzoneIntervalMinutes: 720,
  qzoneSource: '让 AI 现写',
  botName: '',
  styleHint: '',
  allowImages: false,
  galleryPath: '',
  imagesPerPost: 1,
  moodHours: 24,
  checkIntervalSec: 300,
  activeHours: '08:00-23:30',
  ugcRight: 1,
  maxTokens: 400,
  temperature: 1,
  modelTimeoutSec: 40,
  dailyTokenBudget: 60000,
  avoidRepeatDays: 7,
  dryRun: false
};

/** 首次运行时写出的本地词库（之后用户改 words.json 就不会再覆盖）。
 *  词库文件位置：data/mood-qzone/words.json */
const DEFAULT_WORDS = {
  note: '本地词库：内容来源选「只用本地词库」时从这里取；选「让 AI 现写」时它也是给模型的灵感来源。改完存盘即生效，不用重启。一行一条，中文标点随便写。',
  signatures: [
    '今天也是被风轻轻推着走的一天',
    '心情像没拧紧的瓶盖，晃一晃就溢出来',
    '把不开心折成纸船，放它顺水漂走',
    '有点困，但舍不得睡',
    '安静待着也挺好的',
    '雨天适合把心事泡软',
    '正在努力把日子过成自己喜欢的样子',
    '今天的电量还剩百分之三十',
    '脑子里在下小雨，伞借给了别人',
    '慢慢来，反正打不过时间',
    '想把晚风打包带走',
    '情绪有点低，但还能笑出来',
    '努力做一个情绪稳定的大人（尽力了）',
    '晒过太阳的地方，心情会好一点',
    '什么都没做，但很累',
    '沉默是今天的底色',
    '希望明天醒来是晴天',
    '把碎掉的心情一片片捡回来',
    '在人群里偷偷发呆',
    '夜色很好，可惜没人一起看',
    '心口开了一扇小窗，风进来了',
    '不太想说话，只想被抱一下',
    '日子平平淡淡，偶尔泛点光',
    '最近有点懒，但心情不错'
  ],
  posts: [
    '今天的风有点甜，走路的时候忍不住多绕了一圈。回来发现鞋上沾了草籽，也算带回来一点春天。',
    '晚上翻冰箱翻出半盒酸奶，坐在厨房地板上喝完，突然觉得这样的日子也不算差。',
    '群里聊得热火朝天，我插不上话，就安静看着，也挺开心的。',
    '有点困，但不想睡。窗外没什么声音，只有键盘在响。',
    '今天被一句话戳到了，笑着说没事，其实心里记了很久。',
    '买了一杯热奶茶，捧在手里的时候，觉得所有事都可以再等等。',
    '天气转凉了，记得加件衣服。这句话也对我自己说一遍。',
    '把想说的话删了三遍，最后发出去的是一句「嗯，好」。',
    '今天什么都没做成，但把窗户擦干净了，看着亮堂的玻璃，心情也好了一点。',
    '路过一家亮着灯的小店，没进去，只是想了一下里面的人在过什么样的生活。',
    '有点想家，想了三秒钟，然后去打了把游戏。',
    '买了一束便宜的花，放在桌上，房间好像一下就活过来了。',
    '今天心情不错，虽然没什么特别的理由。',
    '睡前刷到一首以前的歌，单曲循环了五遍，把记忆又翻出来晒了一次。',
    '一个人吃饭，一个人回家，一个人发呆。挺好的，真的。',
    '今天也被生活轻轻推了一把，站住了，没倒。'
  ]
};

// ── 模块状态 ──────────────────────────────────────────────────────────────
let api = null;
let log = () => {};
let warn = () => {};
let fetchFn = null;

let timer = null;
let ticking = false;
let busy = false;

let state = blankState();
let stateLoaded = false;
let wordsCache = null;
let wordsCacheMtime = 0;

// ── 小工具 ────────────────────────────────────────────────────────────────
const pad2 = (n) => String(n).padStart(2, '0');

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  const n = num(v, lo);
  return Math.max(lo, Math.min(hi, n));
}

function bool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  return v === 'true' || v === 1 || v === '1';
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** 原子写：先写临时文件再改名，避免读到写了一半的 JSON。 */
function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (error) {
    warn('写入 %s 失败（不影响运行）：%s', path.basename(file), error?.message ?? error);
    return false;
  }
}

function dayKey(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function hhmm(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 「12 分钟前」这种人话时间，面板和日志共用。 */
function fmtAgo(ms) {
  if (!ms) return '还没做过';
  const diff = Date.now() - Number(ms);
  if (diff < 0) return `${fmtDur(-diff)}后`;
  return `${fmtDur(diff)}前`;
}

function fmtIn(ms) {
  if (!ms) return '未排期';
  const diff = Number(ms) - Date.now();
  if (diff <= 0) return '待执行';
  return `${fmtDur(diff)}后`;
}

function fmtDur(ms) {
  const m = Math.max(0, Math.round(Number(ms) / 60000));
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${m} 分钟`;
  const h = m / 60;
  if (h < 24) return `${h.toFixed(1)} 小时`;
  return `${(h / 24).toFixed(1)} 天`;
}

// ── 设置与数据目录 ────────────────────────────────────────────────────────

/** 每次执行时现读设置（照项目约定：绝不在 setup 时快照，否则改了设置不生效）。 */
function settings() {
  const raw = (api && typeof api.config === 'function' ? api.config() : null) || {};
  const out = { ...DEFAULTS };
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  // 空串是有意义的取值（= 用一种默认行为），不能被上面那行"跳过空值"吃掉
  if (raw && raw.botName !== undefined) out.botName = raw.botName;
  if (raw && raw.galleryPath !== undefined) out.galleryPath = raw.galleryPath;
  if (raw && raw.styleHint !== undefined) out.styleHint = raw.styleHint;
  if (raw && raw.activeHours !== undefined && String(raw.activeHours).trim() === '') out.activeHours = '';
  return out;
}

function ensureDataDir() {
  try {
    fs.mkdirSync(ROOT_DIR, { recursive: true });
    fs.mkdirSync(GALLERY_DIR, { recursive: true });
  } catch (error) {
    warn('建数据目录失败：%s', error?.message ?? error);
  }
  if (!fs.existsSync(WORDS_FILE)) {
    writeJson(WORDS_FILE, DEFAULT_WORDS);
  }
  if (!fs.existsSync(README_FILE)) {
    try {
      fs.writeFileSync(README_FILE, dataDirReadme(), 'utf8');
    } catch (error) {
      warn('写 README.md 失败：%s', error?.message ?? error);
    }
  }
  writeConfigMirror();
}

function dataDirReadme() {
  return [
    '# 心情签名与空间 —— 数据目录',
    '',
    '这个目录是插件 `mood-qzone` 自己在用的，和插件 id 同名。',
    '',
    '| 文件 | 是什么 |',
    '|---|---|',
    '| `words.json` | **本地词库**。`signatures` 是签名候选，`posts` 是说说候选。随便改，存盘即生效，不用重启。 |',
    '| `state.json` | 运行状态：今天改了几次签名、发了几条说说、上次时间、去重记录。删掉它 = 重置计数（不会删已经发出去的内容）。 |',
    '| `config.json` | 当前生效配置的**快照，只读**。插件每次运行会刷新它，方便你直接看「现在到底按什么参数在跑」。 |',
    '| `gallery/` | 默认图库。把图片丢进来，然后在面板里把「发说说时带上图片」打开即可。 |',
    '',
    '## 想改设置请去控制台面板',
    '',
    '条数、频次、时段、可见范围、图库路径、名字这些，都在 **QQ Agent 控制台 → 插件 → 心情签名与空间**',
    '里改（点插件卡片上的设置）。那边改完立刻生效。',
    '',
    '`config.json` 是给你"看"的，插件不会读它 —— 直接改它不会有任何效果，别白费劲。',
    '',
    '## 只想先看看它写得好不好？',
    '',
    '面板里打开「演练模式（只看不发）」：它会照常生成内容并写进日志，但**不改签名、不发说说、不请求任何接口**。',
    '看满意了再关掉演练模式。',
    ''
  ].join('\n');
}

/** 把当前生效设置写成快照（只给人看，插件不读它）。 */
function writeConfigMirror() {
  const s = settings();
  const snapshot = {
    _note: '这是插件当前生效配置的快照，仅供查看。要改设置请去 QQ Agent 控制台 → 插件 → 心情签名与空间，改这个文件没有用。',
    plugin: PLUGIN_ID,
    updatedAt: new Date().toISOString(),
    dataDir: ROOT_DIR,
    effective: s
  };
  writeJson(CONFIG_MIRROR, snapshot);
}

/** 本地词库（带 mtime 缓存：用户改完存盘，下一次运行就会读到新的）。 */
function loadWords() {
  let mtime = 0;
  try { mtime = fs.statSync(WORDS_FILE).mtimeMs; } catch { /* 文件还没建 */ }
  if (wordsCache && mtime === wordsCacheMtime) return wordsCache;
  const raw = readJson(WORDS_FILE, null);
  const out = {
    note: typeof raw?.note === 'string' ? raw.note : DEFAULT_WORDS.note,
    signatures: Array.isArray(raw?.signatures) ? raw.signatures : DEFAULT_WORDS.signatures,
    posts: Array.isArray(raw?.posts) ? raw.posts : DEFAULT_WORDS.posts
  };
  wordsCache = out;
  wordsCacheMtime = mtime;
  return out;
}

// ── 状态 ──────────────────────────────────────────────────────────────────

function blankState() {
  return {
    day: '',
    signature: { day: '', count: 0, lastAt: 0, lastText: '', total: 0, recent: [] },
    qzone: { day: '', count: 0, lastAt: 0, lastText: '', total: 0, recent: [], lastImages: [] },
    next: { signatureAt: 0, qzoneAt: 0 },
    usage: { day: '', tokens: 0, calls: 0, fails: 0 },
    lastRunAt: 0,
    lastError: '',
    lastVia: ''
  };
}

function mergeTask(base, raw) {
  if (!raw || typeof raw !== 'object') return base;
  return {
    day: String(raw.day || ''),
    count: num(raw.count, 0),
    lastAt: num(raw.lastAt, 0),
    lastText: String(raw.lastText || ''),
    total: num(raw.total, 0),
    recent: Array.isArray(raw.recent) ? raw.recent.slice(0, 60) : [],
    ...(base.lastImages ? { lastImages: Array.isArray(raw.lastImages) ? raw.lastImages.slice(0, 20) : [] } : {})
  };
}

/** 读状态：只在第一次读盘，之后都在内存里（能力调用要同步、不能有 IO）。 */
function loadState() {
  if (!stateLoaded) {
    stateLoaded = true;
    const raw = readJson(STATE_FILE, null);
    if (raw && typeof raw === 'object') {
      state.day = String(raw.day || '');
      state.signature = mergeTask(state.signature, raw.signature);
      state.qzone = mergeTask(state.qzone, raw.qzone);
      state.next = {
        signatureAt: num(raw.next?.signatureAt, 0),
        qzoneAt: num(raw.next?.qzoneAt, 0)
      };
      state.usage = {
        day: String(raw.usage?.day || ''),
        tokens: num(raw.usage?.tokens, 0),
        calls: num(raw.usage?.calls, 0),
        fails: num(raw.usage?.fails, 0)
      };
      state.lastRunAt = num(raw.lastRunAt, 0);
      state.lastError = String(raw.lastError || '');
      state.lastVia = String(raw.lastVia || '');
    }
  }
  rollDay();
  return state;
}

/** 跨天重置（计数，不重置 lastText —— 去重还要用）。 */
function rollDay(now = Date.now()) {
  const today = dayKey(now);
  if (state.day === today) return false;
  state.day = today;
  state.signature.day = today;
  state.signature.count = 0;
  state.qzone.day = today;
  state.qzone.count = 0;
  state.usage = { day: today, tokens: 0, calls: 0, fails: 0 };
  return true;
}

function saveState() {
  writeJson(STATE_FILE, state);
}

// ── OneBot（插件在定时器里跑，拿不到 ctx.onebot，只能自己调）──────────────

function onebotEndpoint() {
  let cfg = null;
  try { cfg = getConfig(); } catch { /* 配置没就绪就用默认本地口 */ }
  const httpUrl = String(cfg?.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const token = String(cfg?.snowluma?.httpAccessToken || cfg?.snowluma?.accessToken || '');
  return { httpUrl, token };
}

/** 纯透传调用（与内核 onebot.call 同一套约定；失败会抛错，调用方必须 try/catch）。 */
async function onebotCall(action, params = {}, timeoutMs = 30000) {
  const { httpUrl, token } = onebotEndpoint();
  const res = await fetch(`${httpUrl}/${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`OneBot ${action} HTTP ${res.status}`);
  const body = await res.json().catch(() => ({}));
  if (body.status !== 'ok' && body.retcode !== 0) {
    throw new Error(`OneBot ${action} 失败：retcode=${body.retcode ?? body.status} ${body.wording ?? ''}`);
  }
  return body.data;
}

// ── 模型 ──────────────────────────────────────────────────────────────────

function modelCfg() {
  let cfg = null;
  try { cfg = getConfig(); } catch { return null; }
  const a = cfg?.api || {};
  const base = String(a.baseUrl || '').replace(/\/+$/, '');
  const key = String(a.apiKey || '');
  const model = String(a.model || '').trim();
  if (!base || !model) return null;
  return { base, key, model };
}

function wantsAi(value) {
  const v = String(value ?? '').trim().toLowerCase();
  // 面板下拉给的是「让 AI 现写」；也接受手写成 ai / model 的情况
  return v === '' || v.includes('ai') || v.includes('模型') || v === '让 ai 现写';
}

function budgetLeft() {
  const budget = Math.max(0, num(settings().dailyTokenBudget, 60000));
  if (!budget) return Infinity;
  return budget - num(state.usage.tokens, 0);
}

/**
 * 内核 LLM 模块（懒加载 + 缓存）。
 *
 * ⚠️ 为什么不能自己 fetch `/chat/completions`（v1.0.0 踩过的坑）：
 *   直连会绕过内核的模型链路 —— 账号池选端点（llm.endpoint-pick）、
 *   思考参数适配（llm.request-params，thinking-adapters 插件提供）、
 *   失败重试与备选模型降级（llm.retry-advisor）统统不生效。
 *   实测直连会**立刻失败**（思考类模型拿不到适配后的请求体），
 *   结果就是每次都被降级成本地词库 —— 功能"能跑"但永远不是 AI 写的。
 *   走内核这条路，插件不需要知道任何厂商细节。
 */
let llmMod = null;
let llmTried = false;

async function loadLlm() {
  if (llmTried) return llmMod;
  llmTried = true;
  try {
    llmMod = await import('../../src/llm.js');
  } catch (error) {
    warn('加载内核 llm.js 失败（退回直连模型）：%s', error?.message ?? error);
    llmMod = null;
  }
  return llmMod;
}

async function callModel(system) {
  const s = settings();
  const messages = [{ role: 'system', content: system }];
  const maxTokens = clamp(num(s.maxTokens, 400), 64, 1200);
  const temperature = clamp(num(s.temperature, 1), 0, 2);
  const timeoutMs = clamp(num(s.modelTimeoutSec, 40), 5, 120) * 1000;

  // ── 首选：内核的模型入口（账号池 / 思考适配 / 重试 / 备选模型都由它管）──
  const llm = await loadLlm();
  if (llm?.chatCompletionWithRetry) {
    const r = await llm.chatCompletionWithRetry({
      messages,
      temperature,
      maxTokens,
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text = String(r?.message?.content ?? '').trim();
    const usage = r?.usage || {};
    const tokens = num(usage.total_tokens, 0)
      || (num(usage.prompt_tokens, 0) + num(usage.completion_tokens, 0));
    if (!text) {
      const finish = String(r?.finishReason || '');
      throw new Error(`模型返回了空内容（finish=${finish || '?'}，可能是 max_tokens 被思考过程吃光）`);
    }
    return { text, tokens, model: String(r?._usedModel || r?.model || '') };
  }

  // ── 兜底：内核 llm.js 不可用时才直连（会丢掉上面那些机制）──────────────
  const mc = modelCfg();
  if (!mc) throw new Error('没读到模型配置（控制台「设置」页先填好接口地址、模型和 Key）');
  const doFetch = fetchFn || globalThis.fetch;
  const res = await doFetch(`${mc.base}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(mc.key ? { authorization: `Bearer ${mc.key}` } : {})
    },
    body: JSON.stringify({
      model: mc.model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: false
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`模型 HTTP ${res.status}`);
  const data = await res.json().catch(() => ({}));
  const text = String(data?.choices?.[0]?.message?.content ?? '').trim();
  const usage = data?.usage || {};
  const tokens = (Number(usage.prompt_tokens) || 0) + (Number(usage.completion_tokens) || 0);
  if (!text) throw new Error('模型返回了空内容');
  return { text, tokens, model: mc.model };
}

// ── 情绪素材（只读，且只读白名单群）───────────────────────────────────────

/** 允许参考的群：发送白名单里的群。返回 null 表示"白名单为空，不限制"（此时通常也没消息）。 */
function allowedGroups() {
  try {
    const list = (getConfig()?.allow?.groups || []).map(String).filter(Boolean);
    return list.length ? new Set(list) : null;
  } catch {
    return null;
  }
}

/**
 * 收集「最近的聊天情绪」素材。
 * 优先用记忆库的小时摘要（已经是压缩过的、短、干净），没有就退回原始消息存档。
 * 只读群聊、只读白名单群 —— 私聊内容绝不出现在签名/说说里。
 */
function moodDigest() {
  const hours = clamp(num(settings().moodHours, 24), 1, 168);
  const cutoff = Date.now() - hours * 3600 * 1000;
  const allow = allowedGroups();
  const lines = [];
  let chunks = 0;
  let msgs = 0;

  try {
    const dir = path.join(DATA_DIR, 'memory-v2', 'chunks');
    if (fs.existsSync(dir)) {
      const days = new Set();
      for (let i = 0; i <= Math.ceil(hours / 24); i++) days.add(dayKey(Date.now() - i * 86400000));
      const files = fs.readdirSync(dir)
        .filter((f) => f.endsWith('.json') && [...days].some((k) => f.includes(k)));
      const rows = [];
      for (const f of files) {
        const j = readJson(path.join(dir, f), null);
        if (!j) continue;
        if (num(j.when, 0) < cutoff) continue;
        const ck = String(j.chatKey || '');
        if (!ck.startsWith('group:')) continue;
        if (allow && !allow.has(ck.slice(6))) continue;
        rows.push(j);
      }
      rows.sort((a, b) => num(a.when, 0) - num(b.when, 0));
      for (const j of rows.slice(-60)) {
        const one = String(j.summary || '').trim().replace(/\s+/g, ' ');
        if (!one) continue;
        lines.push(one.slice(0, 120));
        chunks++;
      }
    }
  } catch (error) {
    warn('读记忆摘要失败（跳过这一段）：%s', error?.message ?? error);
  }

  if (!lines.length) {
    try {
      const dir = path.join(DATA_DIR, 'messages');
      if (fs.existsSync(dir)) {
        for (const f of fs.readdirSync(dir)) {
          if (!/^group_\d+\.json$/.test(f)) continue;
          const gid = f.slice(6, -5);
          if (allow && !allow.has(gid)) continue;
          const list = readJson(path.join(dir, f), null)?.messages;
          if (!Array.isArray(list)) continue;
          for (const m of list.slice(-40)) {
            if (num(m?.ts, 0) < cutoff) continue;
            const t = String(m?.text ?? '').trim().replace(/\s+/g, ' ');
            if (!t) continue;
            lines.push(`${m?.self ? '我' : String(m?.senderName || '群友').slice(0, 10)}：${t.slice(0, 60)}`);
            msgs++;
          }
        }
      }
    } catch (error) {
      warn('读消息存档失败（跳过这一段）：%s', error?.message ?? error);
    }
  }

  const text = lines.slice(-80).join('\n').slice(-1800);
  return { text, chunks, msgs };
}

// ── 提示词与文本清洗 ──────────────────────────────────────────────────────

function botDisplayName() {
  const custom = String(settings().botName || '').trim();
  if (custom) return custom;
  try { return String(getConfig()?.persona?.botName || '').trim() || '我'; } catch { return '我'; }
}

function personaBrief() {
  try {
    const p = getConfig()?.persona || {};
    const role = String(p.roleText || '').trim();
    return role ? role.slice(0, 700) : '';
  } catch {
    return '';
  }
}

function digestBlock(digest) {
  if (!digest.text) return '（最近没什么聊天记录，凭你现在的心情写就行。）';
  return [
    '最近群里的片段（只是背景素材，别复述、别逐条回应）：',
    digest.text
  ].join('\n');
}

function buildSignaturePrompt(digest, lib) {
  const s = settings();
  const name = botDisplayName();
  const role = personaBrief();
  const lines = [];
  lines.push(`你是「${name}」。`);
  if (role) {
    lines.push('你的人设（节选）：');
    lines.push(role);
    lines.push('');
  }
  lines.push(digestBlock(digest));
  lines.push('');
  lines.push('现在请给自己写一条 QQ 个性签名，反映你此刻的心情。');
  lines.push('要求：');
  lines.push('· 一句话，20 字以内（硬上限 40 字），口语化、有自己的语气');
  lines.push('· 不要引号、不要换行、不要「个性签名」四个字、不要解释');
  lines.push('· 最多一个 emoji，也可以不用');
  lines.push('· 不要出现群友昵称、群号、人名等任何隐私');
  const hint = String(s.styleHint || '').trim();
  if (hint) lines.push(`· 额外要求：${hint}`);
  const pool = lib.signatures.slice(0, 12).map((x) => String(x)).join(' / ');
  if (pool) lines.push(`· 可参考的感觉（不要照抄）：${pool}`);
  lines.push('');
  lines.push('直接输出这一条签名本身。');
  return lines.join('\n');
}

function buildPostPrompt(digest, lib) {
  const s = settings();
  const name = botDisplayName();
  const role = personaBrief();
  const lines = [];
  lines.push(`你是「${name}」。`);
  if (role) {
    lines.push('你的人设（节选）：');
    lines.push(role);
    lines.push('');
  }
  lines.push(digestBlock(digest));
  lines.push('');
  lines.push('现在请发一条 QQ 空间说说，像自己的日常碎碎念。');
  lines.push('要求：');
  lines.push('· 2~3 句，60~120 字左右，可以有 1~2 个 emoji');
  lines.push('· 口语化，不要写成公告、不要 @ 任何人、不要喊口号');
  lines.push('· 不要暴露任何群友昵称、群号、人名等隐私');
  const hint = String(s.styleHint || '').trim();
  if (hint) lines.push(`· 额外要求：${hint}`);
  const pool = lib.posts.slice(0, 6).map((x) => String(x)).join(' / ');
  if (pool) lines.push(`· 可参考的感觉（不要照抄）：${pool}`);
  lines.push('');
  lines.push('直接输出说说正文本身。');
  return lines.join('\n');
}

/** 清洗模型输出：去代码块、去首尾引号、去「签名：」前缀、压平空白。 */
function cleanLine(text, max) {
  let t = String(text || '').trim();
  t = t.replace(/```[a-zA-Z]*/g, '').trim();
  t = t.replace(/^["'“”‘’「」《》【】\s]+/, '').replace(/["'“”‘’「」《》【】\s]+$/, '');
  t = t.replace(/^(个性签名|签名|说说|正文|内容)\s*[:：]\s*/, '');
  t = t.replace(/\r/g, '');
  t = t.split('\n').map((x) => x.trim()).filter(Boolean).join(' ');
  t = t.trim();
  if (max && t.length > max) t = t.slice(0, max).trim();
  return t;
}

// ── 词库取用与去重 ────────────────────────────────────────────────────────

function rememberRecent(task, text) {
  if (!Array.isArray(task.recent)) task.recent = [];
  task.recent.unshift({ text: String(text || '').slice(0, 160), at: Date.now() });
  task.recent = task.recent.slice(0, 40);
}

function pickFromLibrary(list, task) {
  const arr = (Array.isArray(list) ? list : []).map((x) => String(x ?? '').trim()).filter(Boolean);
  if (!arr.length) return '';
  const days = Math.max(0, num(settings().avoidRepeatDays, 7));
  const cutoff = Date.now() - days * 86400000;
  const used = new Set(
    (Array.isArray(task?.recent) ? task.recent : [])
      .filter((x) => num(x?.at, 0) >= cutoff)
      .map((x) => String(x?.text || ''))
  );
  const fresh = arr.filter((x) => !used.has(x));
  const pool = fresh.length ? fresh : arr;
  return pool[Math.floor(Math.random() * pool.length)];
}

// ── 图库 ──────────────────────────────────────────────────────────────────

/**
 * 解析「本地图库地址」：
 *   · 空 → 用 data/mood-qzone/gallery/
 *   · 支持分号/换行分隔多个目录或单个文件
 *   · 支持 http(s) 直链
 */
function galleryImages() {
  const raw = String(settings().galleryPath || '').trim();
  const sources = raw
    ? raw.split(/[\n;；|,，]+/).map((x) => x.trim()).filter(Boolean)
    : [GALLERY_DIR];
  const out = [];
  for (const src of sources) {
    if (/^https?:\/\//i.test(src)) { out.push(src); continue; }
    let st = null;
    try { st = fs.statSync(src); } catch {
      warn('图库地址不存在，已跳过：%s', src);
      continue;
    }
    if (st.isDirectory()) {
      try {
        for (const f of fs.readdirSync(src)) {
          if (IMAGE_RE.test(f)) out.push(path.join(src, f));
        }
      } catch (error) {
        warn('读图库目录失败（%s）：%s', src, error?.message ?? error);
      }
    } else if (st.isFile() && IMAGE_RE.test(src)) {
      out.push(src);
    }
  }
  return [...new Set(out)];
}

/** 随机挑 n 张图（尽量避开上一次用过的），返回 OneBot 能吃的 image 数组。 */
function pickImages(n) {
  const all = galleryImages();
  if (!all.length) return [];
  const last = new Set(Array.isArray(state.qzone.lastImages) ? state.qzone.lastImages : []);
  const fresh = all.filter((x) => !last.has(x));
  const pool = fresh.length >= n ? fresh : all;
  const picked = [];
  const copy = [...pool];
  for (let i = 0; i < n && copy.length; i++) {
    picked.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
  }
  return picked.map((p) => (/^https?:\/\//i.test(p) ? p : toFileUri(p)));
}

// ── 动作 1：改个性签名 ────────────────────────────────────────────────────

async function runSignature(reason = 'scheduled') {
  const s = settings();
  const task = state.signature;
  const lib = loadWords();
  let text = '';
  let via = 'local';
  let tokens = 0;

  if (wantsAi(s.signatureSource) && budgetLeft() > 0) {
    try {
      const digest = moodDigest();
      const r = await callModel(buildSignaturePrompt(digest, lib));
      text = cleanLine(r.text, MAX_SIGNATURE_CHARS);
      if (text) {
        via = 'model';
        tokens = num(r.tokens, 0);
        state.usage.calls = num(state.usage.calls, 0) + 1;
        state.usage.tokens = num(state.usage.tokens, 0) + tokens;
        state.usage.lastDigest = { chunks: digest.chunks, msgs: digest.msgs };
      }
    } catch (error) {
      state.usage.fails = num(state.usage.fails, 0) + 1;
      state.lastModelError = String(error?.message ?? error);
      warn('签名：模型生成失败，改用本地词库（%s）', error?.message ?? error);
    }
  }

  if (!text) { text = pickFromLibrary(lib.signatures, task); via = 'local'; }
  if (!text) throw new Error('本地词库是空的，模型也没产出内容（检查 data/mood-qzone/words.json）');
  if (text.length > MAX_SIGNATURE_CHARS) text = text.slice(0, MAX_SIGNATURE_CHARS);
  if (text === task.lastText) {
    const alt = pickFromLibrary(lib.signatures, task);
    if (alt && alt !== task.lastText) { text = alt; via = `${via}+去重`; }
  }
  if (text === task.lastText) return { ok: false, skipped: true, text, via, error: '和当前签名相同，本轮跳过' };

  if (bool(s.dryRun, false)) {
    log('【演练模式】本来要改的个性签名（%s，%s 字）：%s', via, text.length, text);
    state.lastRunAt = Date.now();
    state.lastVia = `${via}(演练)`;
    return { ok: true, sent: false, dryRun: true, text, via, reason };
  }

  await onebotCall('set_self_longnick', { longNick: text }, 30000);
  task.count = num(task.count, 0) + 1;
  task.lastAt = Date.now();
  task.lastText = text;
  task.total = num(task.total, 0) + 1;
  rememberRecent(task, text);
  state.lastRunAt = Date.now();
  state.lastVia = via;
  state.lastError = '';
  log('个性签名已更新（%s，%s 字）：%s', via, text.length, text);
  return { ok: true, sent: true, text, via, tokens, reason };
}

// ── 动作 2：发 QQ 空间说说 ────────────────────────────────────────────────

async function runPost(reason = 'scheduled') {
  const s = settings();
  const task = state.qzone;
  const lib = loadWords();
  let text = '';
  let via = 'local';
  let tokens = 0;

  if (wantsAi(s.qzoneSource) && budgetLeft() > 0) {
    try {
      const digest = moodDigest();
      const r = await callModel(buildPostPrompt(digest, lib));
      text = cleanLine(r.text, MAX_POST_CHARS);
      if (text) {
        via = 'model';
        tokens = num(r.tokens, 0);
        state.usage.calls = num(state.usage.calls, 0) + 1;
        state.usage.tokens = num(state.usage.tokens, 0) + tokens;
        state.usage.lastDigest = { chunks: digest.chunks, msgs: digest.msgs };
      }
    } catch (error) {
      state.usage.fails = num(state.usage.fails, 0) + 1;
      state.lastModelError = String(error?.message ?? error);
      warn('说说：模型生成失败，改用本地词库（%s）', error?.message ?? error);
    }
  }

  if (!text) { text = pickFromLibrary(lib.posts, task); via = 'local'; }
  if (!text) throw new Error('本地词库是空的，模型也没产出内容（检查 data/mood-qzone/words.json）');
  if (text.length > MAX_POST_CHARS) text = text.slice(0, MAX_POST_CHARS);

  const wantImages = bool(s.allowImages, false);
  const wantCount = clamp(num(s.imagesPerPost, 1), 1, 9);
  const images = wantImages ? pickImages(wantCount) : [];
  if (wantImages && !images.length) {
    warn('想带图但图库是空的（当前地址：%s），这次只发文字', String(s.galleryPath || '').trim() || GALLERY_DIR);
  }

  const params = { content: text, ugc_right: normalizeUgc(s.ugcRight) };
  if (images.length) params.images = images;

  if (bool(s.dryRun, false)) {
    log('【演练模式】本来要发的说说（%s，%s 字%s）：%s',
      via, text.length, images.length ? `，带 ${images.length} 张图` : '', text);
    state.lastRunAt = Date.now();
    state.lastVia = `${via}(演练)`;
    return { ok: true, sent: false, dryRun: true, text, via, images, reason };
  }

  // 90 秒：带图时要走完「本地上传 → 腾讯服务器」整条链路，15 秒不够
  await onebotCall('send_qzone_msg', params, images.length ? 90000 : 30000);

  task.count = num(task.count, 0) + 1;
  task.lastAt = Date.now();
  task.lastText = text;
  task.total = num(task.total, 0) + 1;
  task.lastImages = images.slice(0, 20);
  rememberRecent(task, text);
  state.lastRunAt = Date.now();
  state.lastVia = via;
  state.lastError = '';
  log('QQ 空间说说已发出（%s，%s 字%s）', via, text.length, images.length ? `，${images.length} 张图` : '');
  return { ok: true, sent: true, text, via, images, tokens, reason };
}

function normalizeUgc(v) {
  const n = num(v, 1);
  return [1, 4, 16, 64, 128].includes(n) ? n : 1;
}

// ── 排期 ──────────────────────────────────────────────────────────────────

/** 解析活跃时段；返回 null = 全天。 */
function activeWindow(now = new Date()) {
  const raw = String(settings().activeHours ?? '').trim();
  if (!raw) return null;
  const m = ACTIVE_HOURS_RE.exec(raw);
  if (!m) return null;
  const start = clamp(num(m[1]), 0, 23) * 60 + clamp(num(m[2]), 0, 59);
  const end = clamp(num(m[3]), 0, 23) * 60 + clamp(num(m[4]), 0, 59);
  const cur = now.getHours() * 60 + now.getMinutes();
  const inWin = start <= end ? (cur >= start && cur <= end) : (cur >= start || cur <= end);
  return { start, end, inWin };
}

/** 下一个时段开始时刻（今天还没到就开始于今天，已经过了就是明天）。 */
function nextWindowStart(now = Date.now()) {
  const w = activeWindow(new Date(now));
  if (!w) return now;
  const d = new Date(now);
  d.setHours(Math.floor(w.start / 60), w.start % 60, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** 新一轮的随机首次延迟：1~min(间隔, 20) 分钟，避免每次重载/整点一起冒出来。 */
function firstDelayMs(intervalMinutes) {
  const cap = Math.max(1, Math.min(Math.round(intervalMinutes), 20));
  return (1 + Math.floor(Math.random() * cap)) * 60000;
}

function planNextAt(task, perDay, intervalMinutes, now) {
  if (num(task.count, 0) >= perDay) {
    const d = new Date(nextWindowStart(now));
    d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const gap = Math.max(1, intervalMinutes) * 60000;
  if (task.lastAt && now - num(task.lastAt, 0) < gap) return num(task.lastAt, 0) + gap;
  return now + firstDelayMs(intervalMinutes);
}

function ensureSchedule(s, now) {
  if (!s.signatureEnabled) {
    state.next.signatureAt = 0;
  } else if (!state.next.signatureAt) {
    state.next.signatureAt = planNextAt(
      state.signature,
      Math.max(1, num(s.signaturePerDay, 3)),
      Math.max(1, num(s.signatureIntervalMinutes, 240)),
      now
    );
  }
  if (!s.qzoneEnabled) {
    state.next.qzoneAt = 0;
  } else if (!state.next.qzoneAt) {
    state.next.qzoneAt = planNextAt(
      state.qzone,
      Math.max(1, num(s.qzonePerDay, 1)),
      Math.max(1, num(s.qzoneIntervalMinutes, 720)),
      now
    );
  }
}

function replan(s, which, now) {
  const perDay = which === 'signature' ? num(s.signaturePerDay, 3) : num(s.qzonePerDay, 1);
  const interval = which === 'signature' ? num(s.signatureIntervalMinutes, 240) : num(s.qzoneIntervalMinutes, 720);
  if (which === 'signature') {
    state.next.signatureAt = s.signatureEnabled ? planNextAt(state.signature, Math.max(1, perDay), Math.max(1, interval), now) : 0;
  } else {
    state.next.qzoneAt = s.qzoneEnabled ? planNextAt(state.qzone, Math.max(1, perDay), Math.max(1, interval), now) : 0;
  }
}

// ── 主循环 ────────────────────────────────────────────────────────────────

async function tick() {
  if (ticking || busy) return;
  ticking = true;
  try {
    const s = settings();
    const now = Date.now();
    ensureDataDir();
    loadState();

    if (!s.signatureEnabled && !s.qzoneEnabled) return;

    // 不在允许时段 → 把两个任务都推到时段开始，然后静默
    const w = activeWindow();
    if (w && !w.inWin) {
      const start = nextWindowStart(now);
      let changed = false;
      if (state.next.signatureAt && state.next.signatureAt < start) { state.next.signatureAt = start; changed = true; }
      if (state.next.qzoneAt && state.next.qzoneAt < start) { state.next.qzoneAt = start; changed = true; }
      if (changed) saveState();
      return;
    }

    ensureSchedule(s, now);
    saveState();

    // 签名
    if (s.signatureEnabled && state.next.signatureAt && now >= state.next.signatureAt) {
      busy = true;
      try {
        const r = await runSignature('scheduled');
        if (r?.skipped) state.next.signatureAt = now + 30 * 60000;
        replan(s, 'signature', Date.now());
      } catch (error) {
        state.lastError = `改签名失败：${error?.message ?? error}`;
        warn('改签名失败（%s 分钟后重试）：%s', retryMinutes(s, 'signature'), error?.message ?? error);
        state.next.signatureAt = Date.now() + retryDelayMs(s, 'signature');
      } finally {
        busy = false;
        saveState();
      }
    }

    // 说说
    if (s.qzoneEnabled && state.next.qzoneAt && now >= state.next.qzoneAt) {
      busy = true;
      try {
        const r = await runPost('scheduled');
        if (r?.skipped) state.next.qzoneAt = now + 30 * 60000;
        replan(s, 'qzone', Date.now());
      } catch (error) {
        state.lastError = `发说说失败：${error?.message ?? error}`;
        warn('发说说失败（%s 分钟后重试）：%s', retryMinutes(s, 'qzone'), error?.message ?? error);
        state.next.qzoneAt = Date.now() + retryDelayMs(s, 'qzone');
      } finally {
        busy = false;
        saveState();
      }
    }
  } catch (error) {
    warn('本轮检查出错（跳过，不影响主流程）：%s', error?.message ?? error);
  } finally {
    ticking = false;
  }
}

/** 失败后的重试间隔：5~30 分钟，且不超过正常间隔。 */
function retryDelayMs(s, which) {
  const interval = which === 'signature' ? num(s.signatureIntervalMinutes, 240) : num(s.qzoneIntervalMinutes, 720);
  return Math.min(Math.max(5, Math.round(interval / 4)), 30) * 60000;
}

function retryMinutes(s, which) {
  return Math.round(retryDelayMs(s, which) / 60000);
}

// ── 生命周期 ──────────────────────────────────────────────────────────────

export function setup(a) {
  api = a;
  log = api?.log || (() => {});
  warn = api?.warn || (() => {});
  fetchFn = typeof api?.fetch === 'function' ? api.fetch : null;
  if (!fetchFn) warn('没拿到 api.fetch（清单需要 permissions:["web_fetch"]），模型调用退回全局 fetch');
  // 注意：这里**不**碰网络、不建定时器 —— 那些都在 activate 里（热重载会先 deactivate 再 setup）
}

export function activate() {
  const s = settings();
  ensureDataDir();
  loadState();
  ensureSchedule(s, Date.now());
  saveState();

  if (timer) { clearInterval(timer); timer = null; }
  const everySec = Math.max(60, num(s.checkIntervalSec, 300));
  timer = setInterval(() => { tick().catch(() => {}); }, everySec * 1000);
  timer.unref?.();

  const w = activeWindow();
  if (!s.signatureEnabled && !s.qzoneEnabled) {
    warn('两个功能都关着（自动改签名 / 自动发说说），本插件目前什么都不做');
  } else {
    log('已启用：签名 %s（每天 %s 次 / 间隔 %s 分钟）· 说说 %s（每天 %s 条 / 间隔 %s 分钟）· 时段 %s · 检查间隔 %s 秒',
      s.signatureEnabled ? '开' : '关', num(s.signaturePerDay, 3), num(s.signatureIntervalMinutes, 240),
      s.qzoneEnabled ? '开' : '关', num(s.qzonePerDay, 1), num(s.qzoneIntervalMinutes, 720),
      w ? (s.activeHours || '全天') : '全天', everySec);
    log('下次：签名 %s · 说说 %s；数据目录 %s',
      fmtIn(state.next.signatureAt), fmtIn(state.next.qzoneAt), ROOT_DIR);
  }
  if (bool(s.dryRun, false)) log('⚠️ 演练模式开着：只生成内容写日志，不会真的改签名/发说说');

  // 立刻跑一轮：如果落盘的下次时间已经过了（比如程序重启过），这一轮就会补上
  tick().catch(() => {});
}

export function deactivate() {
  if (timer) { clearInterval(timer); timer = null; }
  // ⚠️ 这里**刻意不 saveState()**：停用时内存里的计数/排期未必比磁盘新
  //    （热重载时旧实例先 deactivate、新实例随后再读盘，写一次就把
  //    磁盘上更新过的排期/状态覆盖回旧的）。状态在每次动作结束后已经落盘，
  //    停用再写一遍没有任何收益，只会制造这种"改了不生效"的怪现象。
  log('已停用：定时器已清理，不会再有签名/说说动作');
}

export function dispose() {
  if (timer) { clearInterval(timer); timer = null; }
}

/** 同步自检（绝不能返回 Promise）。 */
export function available() {
  const s = settings();
  const issues = [];
  const ah = String(s.activeHours ?? '').trim();
  if (ah && !ACTIVE_HOURS_RE.test(ah)) {
    issues.push(`活动时段格式不对（${ah}）：要写成 HH:MM-HH:MM，如 08:00-23:30，留空=全天`);
  }
  if (num(s.checkIntervalSec, 300) < 60) issues.push(`检查间隔不能小于 60 秒（当前 ${s.checkIntervalSec}）`);
  if (!s.signatureEnabled && !s.qzoneEnabled) issues.push('两个功能都关着 —— 打开「自动改个性签名」或「自动发 QQ 空间说说」才会工作');
  if (issues.length) return { ok: false, reason: issues.join('；') };
  return { ok: true };
}

// ── 能力（插件页查看 / 手动试跑）──────────────────────────────────────────

export const providers = {
  /**
   * 供 ai-status 插件的状态面板聚合显示（协议：status.<插件id>）。
   * ⚠️ 必须**同步**返回缓存值，不做 IO / 不 await。
   */
  'status.mood-qzone': () => {
    if (!stateLoaded) loadState();
    const s = settings();
    const sid = String(s.signatureSource || '');
    const qid = String(s.qzoneSource || '');
    return {
      icon: '🌤️',
      title: '心情签名与空间',
      lines: [
        ['签名', `${num(state.signature.count, 0)}/${Math.max(1, num(s.signaturePerDay, 3))} 次 · ${fmtAgo(state.signature.lastAt)}`],
        ['说说', `${num(state.qzone.count, 0)}/${Math.max(1, num(s.qzonePerDay, 1))} 条 · ${fmtAgo(state.qzone.lastAt)}`],
        ['下次', `签名 ${fmtIn(state.next.signatureAt)} · 说说 ${fmtIn(state.next.qzoneAt)}`],
        ['用量', `今日 ${num(state.usage.tokens, 0)} token · ${num(state.usage.calls, 0)} 次调用`]
      ],
      tips: [
        ...(bool(s.dryRun, false) ? ['演练模式开着：不会真的改签名/发说说'] : []),
        ...(state.lastError ? [state.lastError] : []),
        ...(wantsAi(sid) || wantsAi(qid) ? [] : ['内容来源是本地词库，不花 token'])
      ],
      priority: 55
    };
  },

  /** 给控制台/排障看的详细状态。 */
  'moodqzone.status': async () => {
    loadState();
    const s = settings();
    const w = activeWindow();
    return {
      ok: true,
      now: hhmm(Date.now()),
      activeHours: String(s.activeHours || '') || '全天',
      inActiveHours: w ? w.inWin : true,
      dryRun: bool(s.dryRun, false),
      dataDir: ROOT_DIR,
      source: { signature: String(s.signatureSource || ''), qzone: String(s.qzoneSource || '') },
      schedule: {
        signatureAt: state.next.signatureAt ? new Date(state.next.signatureAt).toISOString() : '',
        qzoneAt: state.next.qzoneAt ? new Date(state.next.qzoneAt).toISOString() : ''
      },
      today: {
        signature: { count: num(state.signature.count, 0), max: num(s.signaturePerDay, 3), lastText: state.signature.lastText },
        qzone: { count: num(state.qzone.count, 0), max: num(s.qzonePerDay, 1), lastText: state.qzone.lastText }
      },
      usage: state.usage,
      budgetLeft: budgetLeft() === Infinity ? null : budgetLeft(),
      library: {
        signatures: (Array.isArray(loadWords().signatures) ? loadWords().signatures.length : 0),
        posts: (Array.isArray(loadWords().posts) ? loadWords().posts.length : 0),
        file: WORDS_FILE
      },
      gallery: {
        path: String(s.galleryPath || '').trim() || GALLERY_DIR,
        images: galleryImages().length,
        enabled: bool(s.allowImages, false)
      },
      lastRunAt: state.lastRunAt ? new Date(state.lastRunAt).toISOString() : '',
      lastVia: state.lastVia,
      lastError: state.lastError,
      lastModelError: state.lastModelError || ''
    };
  },

  /** 只生成不发送：先看看它写得好不好。 */
  'moodqzone.preview': async (args = {}) => {
    const kind = String(args?.kind || args?.type || 'both').toLowerCase();
    const lib = loadWords();
    const digest = moodDigest();
    const out = { ok: true, via: 'model', digest: { chunks: digest.chunks, msgs: digest.msgs, chars: digest.text.length } };
    const doSignature = kind === 'both' || kind === 'signature' || kind === '签名';
    const doPost = kind === 'both' || kind === 'post' || kind === '说说' || kind === 'qzone';
    if (doSignature) {
      try {
        const r = await callModel(buildSignaturePrompt(digest, lib));
        out.signature = cleanLine(r.text, MAX_SIGNATURE_CHARS);
      } catch (error) {
        out.via = 'local';
        out.signatureError = String(error?.message ?? error);
        out.signature = pickFromLibrary(lib.signatures, state.signature);
      }
    }
    if (doPost) {
      try {
        const r = await callModel(buildPostPrompt(digest, lib));
        out.post = cleanLine(r.text, MAX_POST_CHARS);
      } catch (error) {
        out.via = 'local';
        out.postError = String(error?.message ?? error);
        out.post = pickFromLibrary(lib.posts, state.qzone);
      }
    }
    out.note = '预览不会改签名、不会发说说、不消耗每日条数（调模型的 token 会算进插件记账）。';
    return out;
  },

  /** 立刻真的跑一次（排障/手动触发用）。kind: signature | post | both */
  'moodqzone.run': async (args = {}) => {
    const kind = String(args?.kind || args?.type || 'both').toLowerCase();
    loadState();
    const out = { ok: true };
    if (kind === 'both' || kind === 'signature' || kind === '签名') {
      try { out.signature = await runSignature('manual'); } catch (error) { out.signature = { ok: false, error: String(error?.message ?? error) }; }
    }
    if (kind === 'both' || kind === 'post' || kind === '说说' || kind === 'qzone') {
      try { out.post = await runPost('manual'); } catch (error) { out.post = { ok: false, error: String(error?.message ?? error) }; }
    }
    saveState();
    return out;
  },

  /** 重置今天的计数与排期（改完频次想立刻重新跑时用）。 */
  // 改完设置想立刻重新计时，或手动排障时用得上。
  'moodqzone.reset': async () => {
    loadState();
    state.signature.count = 0;
    state.qzone.count = 0;
    state.next.signatureAt = 0;
    state.next.qzoneAt = 0;
    state.lastError = '';
    ensureSchedule(settings(), Date.now());
    saveState();
    log('计数与排期已重置（今天重新开始算）');
    return { ok: true, next: state.next };
  }
};
