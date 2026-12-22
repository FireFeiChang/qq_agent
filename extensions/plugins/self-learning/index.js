/**
 * 自主学习 · self-learning
 *
 * 移植思路来自 AstrBot 插件 astrbot_plugin_self_learning（NickMo / AGPL-3.0），
 * 但这是为 QQ Agent 重新实现的**本地统计版**，不包含原项目的 LLM 审查、
 * 人格改写、数据库与 WebUI。两者没有代码复用关系，只共享「从真实聊天里学」
 * 这个产品思路。
 *
 * 它做三件事（全部确定性执行，不经过模型判断）：
 *   ① 对话范例：把「群友说了什么 → 我实际怎么回」成对存档；下次唤醒时按
 *      与当前消息的语义重叠挑最相关的几条注入，学语气/长度，不复读内容。
 *   ② 群黑话：本地分词统计反复出现的词（含人数门槛），连短例句一起记；
 *      注入时提醒模型按语境理解，不生硬解释。
 *   ③ 社交关系：按人统计发言条数、一起聊过的轮数、最近活跃时间，注入
 *      「和谁聊得多」，让称呼与亲近程度更自然。
 *
 * 硬约束：
 *   · 不修改聊天存档、不写 config、不改人设、不发消息、不联网。
 *   · 不额外调用模型：全部是字符串统计，成本为零，只占用一点注入 token。
 *   · 每个 hook 内部全量 try/catch：学不到东西绝不能影响正常回复。
 *   · 数据落在 <data>/self-learning/<chatKey>.json，一个会话一个文件；
 *     删掉插件目录后这些文件不会被自动清理，但也不再被读取。
 *
 * 依据（源码核对）：
 *   · orchestrator.js:776  runHook('before-context', { triggerEntries, store, memory, ... })
 *       在提示词组装之前执行，能拿到本机 ChatStore。
 *   · orchestrator.js:876  runHook('before-llm-messages', { ...ctx, messages })
 *       messages 是同一个数组引用，原地修改会真实进入请求。
 *   · store.js  appendIncoming / appendSelf：群友与自己的消息都在同一份存档里，
 *       self 标记区分「我」；sender.js 每次发送后都会 appendSelf。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../src/config.js';
import { getSkillConfig } from '../../src/skills/config.js';

const ID = 'self-learning';
const DATA_ROOT = path.join(DATA_DIR, ID);
const STATE_VERSION = 1;

const DEFAULTS = {
  groupsOnly: true,
  learnExamples: true,
  learnJargon: true,
  learnSocial: true,
  injectExamples: true,
  injectJargon: true,
  injectSocial: true,
  maxExamples: 3,
  maxJargon: 8,
  maxSocial: 5,
  minTermCount: 3,
  minTermUsers: 2,
  excludeTerms: '',
  maxPairsPerChat: 300,
  exampleMaxAgeDays: 30,
  maxBlockChars: 1600,
  verbose: false
};

let api = null;

// 用 ICU 分词当「常用词检测器」：Segmenter 能认出来的词（更新/估计/家长/世界）
// 基本都是普通话常用词，不适合当群黑话；而新梗（绝绝子/蚌埠住了/亚服/减抗）
// 往往被切成单字或碎片 —— 这种「分词器不认识」恰恰是黑话的强信号。
let segmenter = null;
try {
  segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
} catch { /* 没有 ICU 就只靠词表去噪 */ }

// ── 日志（加载器给的 log 已经带 [skill:self-learning] 前缀）──────────────
function log(...args) {
  try { api?.log?.(args.map(String).join(' ')); } catch { /* 日志失败不影响主流程 */ }
}
function warn(...args) {
  try { api?.warn?.(args.map(String).join(' ')); } catch { /* ignore */ }
}
function verbose(...args) {
  try { if (cfg().verbose) log(...args); } catch { /* ignore */ }
}

function cfg() {
  try {
    return { ...DEFAULTS, ...(getSkillConfig(ID, DEFAULTS) || {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

const clamp = (v, lo, hi, dflt) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
};

function conf() {
  const c = cfg();
  return {
    groupsOnly: c.groupsOnly !== false,
    learnExamples: c.learnExamples !== false,
    learnJargon: c.learnJargon !== false,
    learnSocial: c.learnSocial !== false,
    injectExamples: c.injectExamples !== false,
    injectJargon: c.injectJargon !== false,
    injectSocial: c.injectSocial !== false,
    maxExamples: clamp(c.maxExamples, 1, 8, 3),
    maxJargon: clamp(c.maxJargon, 0, 30, 8),
    maxSocial: clamp(c.maxSocial, 0, 15, 5),
    minTermCount: clamp(c.minTermCount, 2, 50, 3),
    minTermUsers: clamp(c.minTermUsers, 1, 10, 2),
    maxPairsPerChat: clamp(c.maxPairsPerChat, 50, 2000, 300),
    exampleMaxAgeDays: clamp(c.exampleMaxAgeDays, 1, 365, 30),
    maxBlockChars: clamp(c.maxBlockChars, 300, 6000, 1600),
    excludeTerms: String(c.excludeTerms || ''),
    verbose: c.verbose === true
  };
}

// ── 存储 ─────────────────────────────────────────────────────────────────

function safeKey(chatKey) {
  return String(chatKey || 'unknown').replace(/[^a-z0-9_-]/gi, '_');
}

function fileOf(chatKey) {
  return path.join(DATA_ROOT, `${safeKey(chatKey)}.json`);
}

function blank(chatKey) {
  return {
    v: STATE_VERSION,
    chatKey: String(chatKey || ''),
    cursor: 0,
    pairs: [],
    terms: {},
    users: {},
    // 已经出现、但还没等到「我」回复的群友消息。必须跨运行保存：
    // 触发消息在本轮 before-context 就被消费，机器人的回复要到下一轮
    // 才会出现在存档里；只存在内存里会永远配不上对。
    pending: [],
    updated: 0
  };
}

function normalizeState(raw, chatKey) {
  const st = blank(chatKey);
  if (!raw || typeof raw !== 'object') return st;
  st.cursor = Number(raw.cursor) > 0 ? Math.trunc(Number(raw.cursor)) : 0;
  st.pairs = Array.isArray(raw.pairs)
    ? raw.pairs.filter((p) => p && typeof p === 'object' && p.user && Array.isArray(p.bot)).slice(-2000)
    : [];
  st.terms = raw.terms && typeof raw.terms === 'object' && !Array.isArray(raw.terms) ? raw.terms : {};
  st.users = raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users) ? raw.users : {};
  st.pending = Array.isArray(raw.pending)
    ? raw.pending
      .filter((p) => p && typeof p === 'object' && p.text && Number(p.ts) > 0)
      .slice(-5)
    : [];
  st.updated = Number(raw.updated) || 0;
  return st;
}

function sanitizeState(st) {
  st.chatKey = wellFormed(st.chatKey);
  for (const p of st.pairs) {
    p.user = wellFormed(p.user);
    p.un = wellFormed(p.un);
    if (Array.isArray(p.bot)) p.bot = p.bot.map((x) => wellFormed(x));
  }
  for (const t of Object.values(st.terms || {})) {
    if (Array.isArray(t?.s)) {
      for (const sample of t.s) {
        sample.text = wellFormed(sample.text);
        sample.name = wellFormed(sample.name);
      }
    }
  }
  for (const u of Object.values(st.users || {})) u.name = wellFormed(u.name);
  for (const p of st.pending || []) {
    p.text = wellFormed(p.text);
    p.name = wellFormed(p.name);
  }
  return st;
}

function loadState(chatKey) {
  try {
    let text = fs.readFileSync(fileOf(chatKey), 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return sanitizeState(normalizeState(JSON.parse(text), chatKey));
  } catch {
    return blank(chatKey);
  }
}

function saveState(st) {
  try {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
    st.updated = Date.now();
    // 写回前再洗一遍：旧版本截断留下的孤立代理项会在这里被永久清掉
    sanitizeState(st);
    const file = fileOf(st.chatKey);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st), 'utf8');
    try {
      fs.renameSync(tmp, file);
    } catch {
      // Windows 上偶发被占用：退回直接覆盖，最多丢一次写入，不影响对话
      fs.writeFileSync(file, JSON.stringify(st), 'utf8');
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    return true;
  } catch (error) {
    warn('写入学习数据失败：', error?.message ?? error);
    return false;
  }
}

// ── 文本处理 ─────────────────────────────────────────────────────────────

const PLACEHOLDER_RE = /\[[^\]]{1,40}\]/g;
const URL_RE = /https?:\/\/\S+/gi;
const AT_RE = /@[^\s，。！？、：:]{1,24}/g;

/** 只保留可学习的自然语言：去掉引用块、链接、[图片] 占位、@ 片段、QQ 号。 */
function cleanText(text) {
  return String(text || '')
    .replace(URL_RE, ' ')
    // 引用块可能很长、且内含别人的 QQ 号和昵称：整行去掉，避免把「引用」「QQ」
    // 和对方名字学成黑话
    .replace(/\[引用[^\n]*/g, ' ')
    .replace(/\[回复[^\n]*/g, ' ')
    .replace(PLACEHOLDER_RE, ' ')
    .replace(/[（(]\s*QQ\s*[:：]\s*\d+\s*[)）]/gi, ' ')
    .replace(/QQ\s*[:：]\s*\d+/gi, ' ')
    .replace(/\b\d{7,}\b/g, ' ')
    .replace(AT_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_WORDS = new Set([
  // 虚词 / 代词 / 连接
  '的', '了', '着', '过', '吗', '呢', '吧', '啊', '呀', '哦', '噢', '嗯', '哈', '啦', '嘛', '呗',
  '我', '你', '他', '她', '它', '我们', '你们', '他们', '她们', '它们', '大家', '自己', '别人',
  '这个', '那个', '这些', '那些', '这样', '那样', '这里', '那里', '什么', '怎么', '怎样', '为什么',
  '哪', '哪儿', '哪个', '多少', '几个', '一下', '一点', '一些', '一直', '一起', '一样',
  '是', '不是', '就是', '还是', '也是', '但是', '可是', '不过', '然后', '因为', '所以', '如果',
  '虽然', '而且', '或者', '以及', '还有', '只是', '只有', '已经', '正在', '现在', '刚才', '马上',
  '今天', '明天', '昨天', '早上', '晚上', '中午', '时候', '时间', '现在', '最近', '以后', '以前',
  '可以', '可能', '应该', '需要', '知道', '觉得', '感觉', '认为', '希望', '喜欢', '想要',
  '一个', '没有', '没什么', '有点', '真的', '确实', '其实', '反正', '居然', '竟然', '难道',
  '哈哈', '哈哈哈', '哈哈哈哈', '呵呵', '嘿嘿', '嘻嘻', '笑死', '好笑', '好玩',
  '好吧', '好的', '行吧', '对啊', '是啊', '对的', '没错', '没事', '没问题', '谢谢', '感谢',
  '东西', '事情', '问题', '地方', '样子', '意思', '话说', '说起来', '就是说',
  '不会', '不能', '不要', '不用', '不行', '不错', '差不多', '有点', '一点', '一点',
  '看看', '说说', '试试', '想想', '来讲', '来说', '而言', '之类', '这种', '那种',
  '以及', '等等', '之类', '而已', '罢了', '的话', '的时候', '一下', '一次', '两个', '三个',
  // 常见动词/书面词：出现频次高但没有「群黑话」信息量
  'qq', '微信', '提供', '包括', '支持', '使用', '目前', '开始', '结束', '发现', '出现',
  '进行', '表示', '如果', '只要', '只有', '无论', '不管', '虽然', '不过', '然后', '而且',
  '以及', '还有', '或者', '所以', '因为', '但是', '可是', '于是', '总之', '反正',
  '可以', '不能', '不会', '不用', '不要', '没有', '还有', '就是', '不是', '也是', '还是'
]);

// 单字黑话白名单（分词后长度 1 的常见网络用语）
const SINGLE_CHAR_OK = new Set(['草', '乐', '典', '急', '孝', '赢', '麻', '绷', '蚌', '6', '7', '8', '9']);

// 词边界过滤：以这些虚词开头的 n-gram 基本是跨词碎片。
// n-gram 是「新梗不认识」的兜底 —— Intl.Segmenter 会把「绝绝子」切成 绝/绝/子，
// 纯按分词结果永远学不到新梗，所以必须补字符级候选，再用虚词边界+频次+人数去噪。
const PARTICLES = new Set([
  '的', '了', '着', '过', '吗', '呢', '吧', '啊', '呀', '哦', '噢', '嗯', '哈', '啦', '嘛', '呗',
  '么', '咯', '喔', '诶', '是', '在', '和', '与', '及', '就', '都', '也', '还', '很', '太', '又',
  '再', '才', '只', '没', '不', '这', '那', '哪', '被', '把', '给', '让', '对', '从', '到', '向',
  '于', '为', '以', '而', '并', '或', '但', '却', '则', '之', '其', '此'
]);

function boundaryOk(term) {
  if (term.length < 2) return false;
  const first = term[0];
  const last = term[term.length - 1];
  if (PARTICLES.has(first)) return false;
  // 4 字以上允许「……了」结尾（如「蚌埠住了」），3 字以内一律不收
  if (term.length <= 3 && PARTICLES.has(last)) return false;
  return true;
}

function isLaugh(term) {
  return /^(哈|呵|嘿|嘻|呜|哇|嘤|啊)+$/.test(term);
}

/** 本条消息里能整词切出来的常用词（长度 ≥2）。 */
function commonWords(text) {
  const set = new Set();
  if (!segmenter) return set;
  try {
    for (const s of segmenter.segment(text)) {
      if (s && s.isWordLike && String(s.segment).length >= 2) {
        set.add(String(s.segment).toLowerCase());
      }
    }
  } catch { /* ignore */ }
  return set;
}

/**
 * 抽取一条文本里的候选词：中文 2~4 字 n-gram + 英文词 + 单字白名单。
 * 返回 Map<term, 出现次数>。
 */
function extractCandidates(text) {
  const out = new Map();
  const clean = cleanText(text);
  if (!clean) return out;
  const bump = (t, n = 1) => out.set(t, (out.get(t) || 0) + n);
  const common = commonWords(clean);

  const runRe = /[\u4e00-\u9fff]{2,}/g;
  let m;
  while ((m = runRe.exec(clean))) {
    const run = m[0].slice(0, 240);
    for (let n = 2; n <= 4; n += 1) {
      for (let i = 0; i + n <= run.length; i += 1) {
        const t = run.slice(i, i + n);
        if (!boundaryOk(t) || STOP_WORDS.has(t) || isLaugh(t)) continue;
        // 分词器能整词认出的，多半是常用词，不当黑话
        if (common.has(t.toLowerCase())) continue;
        bump(t);
      }
    }
  }

  const latRe = /[a-zA-Z][a-zA-Z0-9_+-]{1,}/g;
  while ((m = latRe.exec(clean))) {
    const t = m[0].toLowerCase();
    if (t.length >= 2 && !STOP_WORDS.has(t) && !common.has(t)) bump(t);
  }
  return out;
}

function tokenSet(text) {
  const set = new Set();
  for (const t of extractCandidates(String(text || '').slice(0, 600)).keys()) {
    if (t.length >= 2 || SINGLE_CHAR_OK.has(t)) set.add(t);
  }
  return set;
}

function truncate(text, n) {
  const s = wellFormed(String(text || '').replace(/\s+/g, ' ').trim());
  if (s.length <= n) return s;
  // ⚠️ 不能用 slice(0,n) 直接切：切在 emoji 的代理对中间会留下孤立高代理项
  // （U+D83D 之类），DeepSeek 的 JSON 解析器会报
  // "unexpected end of hex escape" 并整条请求 400。回退一个码元即可。
  let cut = Math.max(0, n);
  const code = cut > 0 ? s.charCodeAt(cut - 1) : 0;
  if (code >= 0xD800 && code <= 0xDBFF) cut -= 1;
  return `${s.slice(0, cut)}…`;
}

/**
 * 把字符串修成合法 Unicode：孤立代理项替换为 U+FFFD。
 * 这是本次 400 的直接修复 —— 任何进入提示词的内容都必须先过这一层。
 */
function wellFormed(value) {
  const s = String(value ?? '');
  if (typeof s.toWellFormed === 'function') return s.toWellFormed();
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

function relTime(ts) {
  const d = Date.now() - Number(ts || 0);
  if (!Number.isFinite(d) || d < 0) return '刚刚';
  if (d < 60_000) return '刚刚';
  if (d < 3_600_000) return `${Math.max(1, Math.round(d / 60_000))} 分钟前`;
  if (d < 86_400_000) return `${Math.max(1, Math.round(d / 3_600_000))} 小时前`;
  return `${Math.max(1, Math.round(d / 86_400_000))} 天前`;
}

// ── 学习 ─────────────────────────────────────────────────────────────────

function observeUser(st, entry) {
  const uid = String(entry.senderId || '');
  if (!uid) return;
  const u = st.users[uid] || (st.users[uid] = { n: 0, name: '', last: 0, pairs: 0 });
  u.n += 1;
  if (entry.senderName) u.name = String(entry.senderName).slice(0, 40);
  u.last = Math.max(Number(u.last) || 0, Number(entry.ts) || Date.now());
}

function parseExcludes(text) {
  return new Set(
    String(text || '')
      .split(/[,，;；\n]/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean)
  );
}

function observeTerms(st, entry, c) {
  const text = cleanText(entry.text);
  if (!text || text.length < 2) return;
  const exclude = parseExcludes(c.excludeTerms);
  const counts = extractCandidates(text.slice(0, 600));
  const uid = String(entry.senderId || '');
  const ts = Number(entry.ts) || Date.now();
  for (const [term, n] of counts) {
    if (term.length > 12) continue;
    // 防止文本里出现 "__proto__" 这类键污染对象原型
    if (term === '__proto__' || term === 'constructor' || term === 'prototype') continue;
    if (STOP_WORDS.has(term) || STOP_WORDS.has(term.toLowerCase())) continue;
    if (exclude.has(term.toLowerCase())) continue;
    const t = st.terms[term] || (st.terms[term] = { c: 0, u: {}, first: ts, last: ts, s: [] });
    t.c += Math.min(3, n);              // 同一条消息里刷同一个词不重复计满
    if (uid) t.u[uid] = (t.u[uid] || 0) + 1;
    t.last = Math.max(Number(t.last) || 0, ts);
    if (!Array.isArray(t.s)) t.s = [];
    if (t.s.length < 3) {
      t.s.push({ uid, name: String(entry.senderName || '').slice(0, 24), text: truncate(text, 70) });
    }
  }
}

function pruneTerms(st, c) {
  const entries = Object.entries(st.terms);
  if (entries.length <= 500) return;
  entries.sort((a, b) => {
    const sa = (Number(a[1]?.c) || 0) + Object.keys(a[1]?.u || {}).length * 2;
    const sb = (Number(b[1]?.c) || 0) + Object.keys(b[1]?.u || {}).length * 2;
    return sb - sa;
  });
  const keep = new Set(entries.slice(0, 400).map(([k]) => k));
  for (const k of Object.keys(st.terms)) {
    if (!keep.has(k)) delete st.terms[k];
  }
}

/**
 * 扫描新增存档，更新范例/黑话/社交统计。
 * @returns {boolean} 是否有写入
 */
function learn(chatKey, kind, store, c) {
  if (!store) return false;
  let entries = [];
  try {
    entries = store.recent(chatKey, { limit: 300 }) || [];
  } catch {
    return false;
  }
  if (!entries.length) return false;

  const st = loadState(chatKey);
  const cursor = Number(st.cursor) || 0;
  const fresh = entries.filter((e) => e && Number(e.id) > cursor);
  if (!fresh.length) return false;

  let dirty = false;
  // 跨运行保留：上一轮触发批还没等到回复的消息，在这里继续等
  let pending = Array.isArray(st.pending) ? st.pending.slice(-5) : [];
  let lastPair = null;         // 同一次进批里连续多发时并进同一条范例

  for (const e of fresh) {
    const id = Number(e.id) || 0;
    if (id > 0) {
      st.cursor = Math.max(Number(st.cursor) || 0, id);
      dirty = true;
    }

    if (!e.self) {
      lastPair = null;         // 有人说话了：上一条范例的连续发送窗口关闭
      if (c.learnSocial) observeUser(st, e);
      if (c.learnJargon) observeTerms(st, e, c);
      const text = cleanText(e.text);
      if (text) {
        pending.push({
          uid: String(e.senderId || ''),
          name: String(e.senderName || '').slice(0, 24),
          text: truncate(text, 180),
          ts: Number(e.ts) || Date.now()
        });
        if (pending.length > 5) pending.shift();
      } else {
        pending = [];          // 纯图片/表情，不当作语言样本
      }
      continue;
    }

    // ── 自己发的消息 ──
    const botText = cleanText(e.text);
    const ts = Number(e.ts) || Date.now();
    if (!botText) { pending = []; continue; }

    // 只和最近 10 分钟内的前文配对：放了几个小时的消息多半不是在回它
    pending = pending.filter((p) => ts - Number(p.ts || 0) <= 10 * 60 * 1000);

    // 同一次回复拆成多条：并进同一条范例，避免「一句一条」占满范例库。
    // 必须在 pending 判空之前处理 —— 上一条已经配过对，pending 现在是空的。
    if (lastPair && ts - lastPair.lastTs < 15_000 && lastPair.bot.length < 3) {
      lastPair.bot.push(truncate(botText, 180));
      lastPair.lastTs = ts;
      dirty = true;
      continue;
    }

    if (!pending.length) {
      // 主动发言 / 上一轮已经配过对：没有「前文」，不构成样本
      continue;
    }

    if (c.learnExamples) {
      const primary = pending[pending.length - 1];
      const userText = truncate(pending.map((p) => p.text).join('\n'), 360);
      lastPair = {
        ts: pending[0].ts,
        at: ts,
        u: primary.uid,
        un: primary.name,
        user: userText,
        // 预存检索用 token：否则每次请求都要把 300 条范例重新切一遍
        tk: [...tokenSet(userText)].slice(0, 40),
        bot: [truncate(botText, 180)],
        lastTs: ts
      };
      st.pairs.push(lastPair);
      const u = st.users[primary.uid];
      if (u) u.pairs = (Number(u.pairs) || 0) + 1;
      dirty = true;
    }
    pending = [];
  }

  if (!dirty) return false;

  // 把还没等到回复的前文存回去，下一轮继续尝试配对
  st.pending = pending.slice(-5);

  // 上限：范例只留最新 N 条
  if (st.pairs.length > c.maxPairsPerChat) {
    st.pairs = st.pairs.slice(-c.maxPairsPerChat);
  }
  pruneTerms(st, c);
  return saveState(st);
}

// ── 注入 ─────────────────────────────────────────────────────────────────

function scoreExample(pair, trigTokens, trigUid, now, maxAgeMs) {
  const age = now - Number(pair.at || pair.ts || 0);
  if (!Number.isFinite(age) || age > maxAgeMs) return -1;
  const toks = Array.isArray(pair.tk) && pair.tk.length
    ? new Set(pair.tk)
    : tokenSet(pair.user || '');      // 兼容旧数据（没有预存 token）
  let overlap = 0;
  for (const t of trigTokens) if (toks.has(t)) overlap += 1;
  const recency = 1 - Math.min(1, age / maxAgeMs);      // 0~1
  const sameUser = trigUid && pair.u === trigUid ? 0.6 : 0;
  return overlap * 3 + sameUser + recency;
}

function renderExamples(st, trigText, c, trigUid = '') {
  const now = Date.now();
  const maxAgeMs = c.exampleMaxAgeDays * 86_400_000;
  const trigTokens = tokenSet(trigText);
  const scored = (st.pairs || [])
    .map((p) => ({ p, s: scoreExample(p, trigTokens, trigUid, now, maxAgeMs) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s);

  const out = [];
  const seen = new Set();
  for (const { p } of scored) {
    if (out.length >= c.maxExamples) break;
    const bot = (p.bot || []).map((x) => String(x || '').trim()).filter(Boolean).join(' / ');
    if (!bot) continue;
    const key = `${p.user}\u0000${bot}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const who = p.un ? `群友「${p.un}」` : '群友';
    out.push(`· ${who}：${truncate(p.user, 120)} → 我：${truncate(bot, 150)}`);
  }
  if (!out.length) return '';
  return [
    '【本会话真实对话参考（系统从历史里归纳，只学语气、长度和用词，不要照抄内容，也不要提到“参考/学习”）】',
    ...out
  ].join('\n');
}

function renderJargon(st, c) {
  const all = Object.entries(st.terms || {})
    .map(([term, t]) => ({
      term,
      c: Number(t?.c) || 0,
      users: Object.keys(t?.u || {}).length,
      last: Number(t?.last) || 0,
      samples: Array.isArray(t?.s) ? t.s : []
    }))
    .filter((x) => x.c >= c.minTermCount && x.users >= c.minTermUsers)
    .sort((a, b) => (b.c + b.users * 2) - (a.c + a.users * 2));

  // 子串去重：选中「绝绝子」后，不再单列「绝绝」
  const selected = [];
  for (const x of all) {
    if (selected.length >= c.maxJargon * 2) break;
    const covered = selected.some((y) => y.term.length > x.term.length
      && y.term.includes(x.term));
    if (covered) continue;
    selected.push(x);
  }
  // 后置再压一遍：先被选中的短词如果被更长的词包含，让位给更具体的梗
  const finalList = selected.filter((x) => !selected.some((y) => y !== x
    && y.term.length > x.term.length
    && y.term.length - x.term.length <= 2
    && y.term.includes(x.term))).slice(0, c.maxJargon);
  if (!finalList.length) return '';

  const lines = finalList.map((x) => {
    const s = x.samples.find((sm) => sm && sm.text);
    const sample = s ? `；例：${s.name ? `${s.name}：` : ''}${truncate(s.text, 42)}` : '';
    return `· ${x.term}（${x.c} 次 / ${x.users} 人${sample}）`;
  });
  return [
    '【本群黑话与高频词（按出现次数统计，不是词典；结合上下文理解，不要生硬解释或刻意使用）】',
    ...lines
  ].join('\n');
}

function renderSocial(st, c) {
  const rows = Object.entries(st.users || {})
    .map(([uid, u]) => ({
      uid,
      name: String(u?.name || uid).slice(0, 24),
      n: Number(u?.n) || 0,
      pairs: Number(u?.pairs) || 0,
      last: Number(u?.last) || 0
    }))
    .filter((x) => x.n >= 2)
    .sort((a, b) => (b.pairs * 3 + b.n) - (a.pairs * 3 + a.n))
    .slice(0, c.maxSocial);
  if (!rows.length) return '';

  const lines = rows.map((x) => {
    const rel = x.pairs >= 5 ? '常聊' : x.pairs >= 2 ? '聊过' : '眼熟';
    return `· ${x.name}：${rel}，一起聊过 ${x.pairs} 轮、发过 ${x.n} 条，最近 ${relTime(x.last)}`;
  });
  return [
    '【本群社交关系（按互动量统计，只是参考；不要区别对待，也不要点破“关系/统计”这类词）】',
    ...lines
  ].join('\n');
}

function buildBlock(chatKey, trigText, c, trigUid = '') {
  if (!c.injectExamples && !c.injectJargon && !c.injectSocial) return '';
  const st = loadState(chatKey);
  const parts = [];
  try {
    if (c.injectExamples) parts.push(renderExamples(st, trigText, c, trigUid));
    if (c.injectJargon) parts.push(renderJargon(st, c));
    if (c.injectSocial) parts.push(renderSocial(st, c));
  } catch (error) {
    warn('组装学习内容失败：', error?.message ?? error);
    return '';
  }
  let out = wellFormed(parts.filter(Boolean).join('\n\n'));
  if (out.length > c.maxBlockChars) {
    // 同样不能切在代理对中间
    let cut = Math.max(0, c.maxBlockChars - 1);
    const code = cut > 0 ? out.charCodeAt(cut - 1) : 0;
    if (code >= 0xD800 && code <= 0xDBFF) cut -= 1;
    out = `${out.slice(0, cut)}…`;
  }
  return wellFormed(out);
}

// ── 本轮触发文本（before-context → before-llm-messages 传递）────────────
const pendingTrigger = new Map();

function setPendingTrigger(sessionId, entries) {
  if (!sessionId) return;
  const list = Array.isArray(entries) ? entries : [];
  const text = list
    .map((e) => cleanText(e?.text))
    .filter(Boolean)
    .join('\n')
    .slice(0, 600);
  const last = [...list].reverse().find((e) => e && !e.self && e.senderId);
  pendingTrigger.set(String(sessionId), { text, uid: String(last?.senderId || '') });
  if (pendingTrigger.size > 100) {
    // 只保留最近写入的 50 个，防止异常路径下泄漏
    const keys = [...pendingTrigger.keys()].slice(0, pendingTrigger.size - 50);
    for (const k of keys) pendingTrigger.delete(k);
  }
}

function takePendingTrigger(sessionId) {
  if (!sessionId) return { text: '', uid: '' };
  const key = String(sessionId);
  const v = pendingTrigger.get(key) || { text: '', uid: '' };
  pendingTrigger.delete(key);
  return v;
}

// ── 钩子 ─────────────────────────────────────────────────────────────────

function onBeforeContext(ctx = {}) {
  try {
    const c = conf();
    const kind = String(ctx.kind || '');
    if (c.groupsOnly && kind !== 'group') return;
    if (ctx.chatKey) {
      learn(ctx.chatKey, kind, ctx.store, c);
    }
    setPendingTrigger(ctx.sessionId, ctx.triggerEntries);
  } catch (error) {
    warn('before-context 失败：', error?.message ?? error);
  }
}

function onBeforeLlmMessages(ctx = {}) {
  try {
    const c = conf();
    const kind = String(ctx.kind || '');
    if (c.groupsOnly && kind !== 'group') return;
    const messages = ctx.messages;
    if (!Array.isArray(messages) || !messages.length || !ctx.chatKey) return;

    const trigger = takePendingTrigger(ctx.sessionId);
    const block = buildBlock(ctx.chatKey, trigger.text, c, trigger.uid);
    if (!block) return;

    // 找到最后一条 user 消息（正常情况下就是本轮的用户提示）。
    let target = null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user' && typeof messages[i].content === 'string') {
        target = messages[i];
        break;
      }
    }
    if (!target) return;
    if (target.content.includes('【本会话真实对话参考')) return;

    // 插在【当前时间】之前：时间仍保持最末，学习内容靠近末尾（模型注意力更好），
    // 且只影响本就每次变化的尾部，不会破坏更前面的缓存前缀。
    // ⚠️ 整段 content 也要过 wellFormed：QQ 昵称/历史里可能残留孤立代理项，
    //    那个字符一旦进请求体，DeepSeek 会直接 400（unexpected end of hex escape）。
    const content = wellFormed(target.content);
    const anchor = '\n\n【当前时间】';
    const idx = content.lastIndexOf(anchor);
    if (idx >= 0) {
      target.content = `${content.slice(0, idx)}${anchor.slice(0, 2)}${block}${content.slice(idx)}`;
    } else {
      target.content = `${content}\n\n${block}`;
    }
    target.content = wellFormed(target.content);
    verbose(`已注入 ${block.length} 字符（会话 ${ctx.chatKey}，kind=${kind}）`);
  } catch (error) {
    warn('before-llm-messages 失败：', error?.message ?? error);
  }
}

// ── 生命周期 / 扩展点 ───────────────────────────────────────────────────

export function setup(a) {
  api = a;
  try { fs.mkdirSync(DATA_ROOT, { recursive: true }); } catch { /* 写入时再报 */ }
  log('自主学习已加载（本地统计版 v1.0.1）：范例 / 黑话 / 社交关系，默认只学群聊');
}

export function available() {
  return true;
}

export function activate() {}
export function deactivate() {}
export function dispose() {
  pendingTrigger.clear();
}

export const hooks = {
  'before-context': onBeforeContext,
  'before-llm-messages': onBeforeLlmMessages
};

/** 只读状态，便于排障（加载器不消费）。 */
export const providers = {
  'self-learning.status': () => {
    try {
      const files = fs.existsSync(DATA_ROOT)
        ? fs.readdirSync(DATA_ROOT).filter((f) => f.endsWith('.json')).length
        : 0;
      return { ok: true, dataDir: DATA_ROOT, chats: files, version: '1.0.1' };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }
};

/** 测试/排障用（加载器不消费）。 */
export const internals = {
  cleanText, extractCandidates, tokenSet, wellFormed, truncate, learn, buildBlock, renderExamples, renderJargon, renderSocial, loadState, saveState, fileOf, DEFAULTS
};
