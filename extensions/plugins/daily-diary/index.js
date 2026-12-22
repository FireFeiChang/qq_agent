// 她的日记（确定性型 / plugins/）
//
// ── 设计原则（照用户原话，别拧）─────────────────────────────────────────
// 「你只是给她开一个文件夹，剩下的她自己来。」
//   · 不要数据库。一个 diary.jsonl，一行一条，纯文本：能双击看、能 grep、能手改、
//     备份就是复制一个文件。
//   · 只给两个动作：写一条、看最近几条。**不给**删除、不给改某一天 —— 那是主人的活。
//   · 不规定今天要写什么。一旦开始替她想内容，那就不是她的日记，是写给她看的台词。
//   · 不固定时间写：每天 23:00 准时写一条 → 那叫打卡，不叫日记。
//     让她在"想说点什么"的时候写。
//   · 不写总结句：「今天真是充实的一天」这种不要。要「那只梨没回来」这种。
//   · 不写成汇报：工具描述里不出现"你应该记录今天发生的事"，只写"你可以写点什么"。
//     否则她的日记会变成「今天主人问了我一个问题，我都回答了」。
//
// ── 与核心的关系（零侵入）──────────────────────────────────────────────
//   setup/activate/deactivate   起停"起念头"的定时器（默认关，impulseEnabled）
//   src/config.js      DATA_DIR / getConfig      数据根与 SnowLuma 连接参数
//   src/llm.js         chatCompletion            由模型自己决定写还是不写
//   src/onebot.js      OneBotClient              可选：写好后私聊发一份
//   src/personas.js    PERSONAS                  让日记的语气跟人设一致
//   api.registerTool                             write_one / recent_diary 两个动作

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, getConfig } from '../../src/config.js';
import { chatCompletion, resolveApiKey } from '../../src/llm.js';
import { OneBotClient } from '../../src/onebot.js';
import { PERSONAS } from '../../src/personas.js';

const FILE_NAME = 'diary.jsonl';

const DEFAULTS = {
  enabled: true,
  dir: '',
  maxPerDay: 3,
  minGapMinutes: 180,
  nothingNewMinutes: 120,
  impulseEnabled: false,
  impulseIntervalMinutes: 90,
  activeFrom: '09:00',
  activeTo: '02:00',
  maxEntryChars: 250,
  maxRead: 8,
  sendEnabled: false,
  sendTo: '',
  model: '',
  debug: false
};

let api = null;
let timer = null;
let running = false;
let lastError = '';
let lastDecision = null;   // { at, wrote, day, reason }
let lastActivityAt = 0;    // 上一次她回话的时刻（after-response 钩子写的）
let ob = null;

const log = (...a) => { try { (api?.log ?? console.log)('[diary]', ...a); } catch { /* ignore */ } };
const warn = (...a) => { try { (api?.warn ?? console.warn)('[diary]', ...a); } catch { /* ignore */ } };

function settings() {
  const raw = (api && typeof api.config === 'function' ? api.config() : null) || {};
  const out = { ...DEFAULTS };
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');
function dayKeyOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function stampOf(ms) {
  const d = new Date(ms);
  return `${dayKeyOf(ms)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function parseTimeOfDay(text, fallback) {
  const m = String(text || '').trim().match(/^(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
  if (!m) return fallback;
  const h = Number(m[1]); const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return h * 60 + min;
}
/** 活跃时段判断，支持跨零点（09:00→02:00）。 */
function inActiveWindow(now = new Date()) {
  const s = settings();
  const from = parseTimeOfDay(s.activeFrom, 9 * 60);
  const to = parseTimeOfDay(s.activeTo, 2 * 60);
  const cur = now.getHours() * 60 + now.getMinutes();
  return from <= to ? (cur >= from && cur < to) : (cur >= from || cur < to);
}

// ── 日记文件：一行一条 JSON，纯文本 ─────────────────────────────────────
function diaryFile() {
  const s = settings();
  const dir = String(s.dir || '').trim()
    ? path.resolve(String(s.dir).trim())
    : path.join(DATA_DIR, '日记');
  return path.join(dir, FILE_NAME);
}
function ensureDir() {
  try { fs.mkdirSync(path.dirname(diaryFile()), { recursive: true }); } catch { /* 写盘时报错更清楚 */ }
}

/** 读全部条目（按时间升序）。坏行直接跳过，绝不因为一行坏了就整个文件读不出来。 */
function readAll() {
  let text = '';
  try { text = fs.readFileSync(diaryFile(), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      const j = JSON.parse(s);
      if (j && (j.content || j.text)) {
        out.push({
          time: String(j.time || ''),
          mood: String(j.mood || ''),
          content: String(j.content || j.text || ''),
          mode: String(j.mode || ''),
          at: Number(j.at) || 0
        });
      }
    } catch { /* 手改坏的行走这儿：跳过，不影响其余 */ }
  }
  out.sort((a, b) => (a.at || 0) - (b.at || 0));
  return out;
}

/**
 * 追加一条。返回落盘的那一条。
 *
 * ⚠️ 字数上限是**软目标**（用户定的：250 字，可以适当超出），所以这里**不按上限拒收**。
 * 但也绝不 slice —— 日记最怕半句话：「主人说想学计算机是为了帮我拓展功能。笨蛋，那种理由撑不久」
 * 这种截断比不写还伤。所以：上限附近照写，写得离谱（超过上限 2 倍）才在写之前请她收一次。
 * 这里只留一道 4000 字的疯跑护栏，防的是模型抽风把一整篇对话塞进本子。
 */
function appendOne({ content, mood = '', at = Date.now(), source = 'tool', mode = '' }) {
  const text = String(content ?? '').replace(/\s*\n+\s*/g, ' ').trim();
  if (!text) throw new Error('内容为空，没写进去');
  if (text.length > 4000) {
    throw new Error(`这条 ${text.length} 字，明显是抽风了，没写进去`);
  }
  const entry = {
    time: stampOf(at),
    mood: String(mood ?? '').trim().slice(0, 12),
    content: text,
    at,
    source,
    ...(mode ? { mode } : {})
  };
  ensureDir();
  fs.appendFileSync(diaryFile(), `${JSON.stringify({ ...entry, mode: entry.mode || undefined })}\n`, 'utf8');
  log(`写了一条（${entry.time}${mode ? ' · ' + mode : ''}${entry.mood ? ' · ' + entry.mood : ''}）：${text.slice(0, 40)}`);
  return entry;
}

function entriesToday(all = readAll(), at = Date.now()) {
  const day = dayKeyOf(at);
  return all.filter((e) => (e.time || '').startsWith(day));
}

// ── 取最近的聊天，供"要不要写点什么"判断用 ─────────────────────────────
function chatLabel(key) {
  if (key.startsWith('private:')) return '私聊';
  if (key.startsWith('group:')) return '群';
  return key;
}
function formatMsg(msg, selfName) {
  const who = msg.self ? String(selfName || '我') : String(msg.senderName || msg.senderId || '某人');
  return `${who}：${String(msg.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)}`;
}
/** 取 [since, now] 内的消息（最多 max 条，返回最近的那批）。 */
function recentMessages({ since, max }) {
  let files = [];
  try { files = fs.readdirSync(path.join(DATA_DIR, 'messages')).filter((f) => f.endsWith('.json')); } catch { return []; }
  const selfName = (() => { try { return getConfig()?.persona?.botName || '我'; } catch { return '我'; } })();
  const all = [];
  for (const f of files) {
    let data = null;
    try { data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'messages', f), 'utf8')); } catch { continue; }
    const key = String(data?.chatKey || '');
    for (const m of Array.isArray(data?.messages) ? data.messages : []) {
      const ts = Number(m?.ts) || 0;
      if (!ts || ts < since) continue;
      all.push({ ts, text: `[${chatLabel(key)}] ${formatMsg(m, selfName)}` });
    }
  }
  all.sort((a, b) => a.ts - b.ts);
  return all.slice(-Math.max(1, max)).map((x) => x.text);
}

// ── 她自己决定写不写 ─────────────────────────────────────────────────────
function roleText() {
  try {
    const cfg = getConfig();
    const role = String(cfg?.persona?.roleText || '').trim();
    if (role) return role;
    const key = String(cfg?.persona?.botName || '').trim();
    if (key && PERSONAS?.[key]?.roleText) return String(PERSONAS[key].roleText);
  } catch { /* 取不到人设不算致命 */ }
  return '';
}

/**
 * 共同的口气规矩。
 *
 * ⚠️ 长度**不在这里定** —— 用户定的是"一两句 / 一长段，两种随机"，
 * 所以长度由 pickMode() 掷骰子后写进 ask 里（见 buildImpulsePrompt）。
 * 这里只管"不许变成什么"，不管"必须多长"。
 */
const VOICE_RULES = `写日记的规矩（她自己的规矩，不是任务清单）：
- 写具体的东西、具体的东西的名字、具体的动作。要「那只梨没回来」这种，不要「今天真是充实的一天」这种。
- 禁止总结腔、禁令句、感悟句、排比、升华。
- 禁止台账式罗列今天发生了什么。不写「他今天问了我一个问题，我都回答了」这种汇报。
- 只记她真想记的那点东西：一件小事、一个念头、一句没说完的话、一个别人早就忘了的细节。
- 可以不写心情；真要写就一个词，别展开。`;

/** 两种写法，随机（用户要求：可以一两句，也可以一长段）。 */
export function pickMode() {
  return Math.random() < 0.5 ? 'short' : 'long';
}

function lengthInstruction(mode, name) {
  if (mode === 'long') {
    return `这次写**长一点**：一段话，四到八句，像把这件事从头到尾摊开讲给自己听。
可以带一点当时的感觉、当时没说出口的话。但**仍然不许**总结腔、不许感悟、不许升华 —— 长不等于空。`;
  }
  return `这次写**短的**：一到三句就收住，像随手丢下的一句话。
不用交代前因后果，别人看不懂也没关系，本子只有${name}自己会翻。`;
}

function buildImpulsePrompt({ transcript, prior, name, mode = 'short', maxChars = 250 }) {
  const head = `你是「${name}」。现在是 ${stampOf(Date.now())}。
你有一个自己的日记本，只有你能写，主人想看的时候会自己来翻。`;
  const persona = roleText() ? `\n【你的人设】\n${roleText().slice(0, 3000)}\n` : '';
  const week = prior.length
    ? `\n【你最近写过的（别重复这些）】\n${prior.map((e) => `· ${e.content}`).join('\n')}\n`
    : '\n【你还没写过什么。】\n';
  const chat = transcript.length
    ? `\n【最近聊天里的一些片段】\n${transcript.join('\n')}\n`
    : '\n【最近没什么人说话。】\n';
  const ask = `
${VOICE_RULES}

${lengthInstruction(mode, name)}
（参考量：往后写着大概 ${maxChars} 字上下，多一点少一点都无所谓，不是硬线。）

现在自己做决定：
· 如果有那么一点想记下来的东西 —— 就写下来。
· 如果没什么想写的、或者刚才那点感觉已经过去了 —— 就什么都不写。这很正常。

要写，就只输出日记正文本身（不要引号、不要前缀、不要"日记："）；
不想写，就只输出四个字：不想写了`;
  return `${head}\n${persona}${week}${chat}${ask}`;
}

function cleanEntry(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```[a-zA-Z]*\s*/u, '').replace(/```\s*$/u, '').trim();
  s = s.replace(/^(日记|想写|写)\s*[:：]\s*/u, '').trim();
  s = s.replace(/^["“'「](.*)["”'」]$/u, '$1').trim();
  return s.replace(/\s*\n+\s*/g, ' ').trim();
}
function isSkip(text) {
  const s = String(text ?? '').replace(/[\s。.！!，,、]/g, '');
  if (!s) return true;
  if (s.length <= 12 && /不想写|没什么想写|没有想写|不写了|算了|无事|skip|nothing/i.test(s)) return true;
  return false;
}

async function callModel(messages, { maxTokens = 400 } = {}) {
  const s = settings();
  let overrides = null;
  const model = String(s.model || '').trim();
  if (model) {
    const cfg = getConfig() || {};
    // ⚠️ overrides 一给就整体替代 effectiveApi()：必须是一份完整的 api 配置，
    //    只传 { timeoutMs } 会让 baseUrl 变 undefined → fetch 报 "Invalid URL"。
    overrides = { ...(cfg.api || {}), apiKey: resolveApiKey(cfg), model, timeoutMs: 120000 };
  }
  return chatCompletion({
    messages,
    tools: null,
    temperature: null,
    ...(overrides ? { overrides } : {}),
    maxTokens,
    skillContext: { thinkingMode: 'off' },
    tag: 'diary-impulse'
  });
}

/**
 * 起一次念头：由她自己决定写还是不写。
 * @returns {Promise<{wrote:boolean, reason?:string, entry?:object, skipped?:string}>}
 */
async function consider({ now = Date.now(), source = 'timer' } = {}) {
  const s = settings();
  if (running) return { wrote: false, skipped: '上一次还在写' };
  if (s.enabled === false || s.impulseEnabled !== true) return { wrote: false, skipped: '自己写是关的' };
  running = true;
  try {
    return await considerInner({ now, source });
  } finally {
    running = false;
  }
}

async function considerInner({ now = Date.now(), source = 'timer' } = {}) {
  const s = settings();
  const all = readAll();

  // ── 本地闸门：能在不花 token 的情况下判掉的，就别去问模型 ──
  const today = entriesToday(all, now);
  const max = Math.max(1, Number(s.maxPerDay) || 3);
  if (today.length >= max) return { wrote: false, skipped: `今天已经写了 ${today.length} 条（上限 ${max}）` };
  const gapMs = Math.max(0, Number(s.minGapMinutes) || 0) * 60000;
  const lastAt = all.length ? (all[all.length - 1].at || 0) : 0;
  if (lastAt && now - lastAt < gapMs) {
    return { wrote: false, skipped: `距上一条才 ${Math.round((now - lastAt) / 60000)} 分钟（要求间隔 ${s.minGapMinutes} 分钟）` };
  }

  const idleMs = Math.max(10, Number(s.nothingNewMinutes) || 120) * 60000;
  const transcript = recentMessages({ since: now - Math.max(idleMs, 60 * 60000), max: 40 });
  if (transcript.length === 0) return { wrote: false, skipped: '最近没什么人说话' };

  const prior = all.slice(-6);
  // 两种写法随机：这次是「随手一两句」还是「摊开写一长段」
  const mode = pickMode();
  const maxChars = Math.max(20, Number(s.maxEntryChars) || 250);
  let name = '我';
  try { name = getConfig()?.persona?.botName || '我'; } catch { /* 用默认 */ }

  const res = await callModel([
    { role: 'system', content: '你就是这个角色本人，正在决定要不要在自己的日记本上写点什么。不要解释，不要客套。' },
    { role: 'user', content: buildImpulsePrompt({ transcript, prior, name, mode, maxChars }) }
  ], { maxTokens: mode === 'long' ? 800 : 300 });

  const raw = String(res?.message?.content ?? '');
  if (isSkip(raw)) {
    log(`这次没写（${mode}）：${raw.trim().slice(0, 30) || '（空）'}`);
    return { wrote: false, skipped: '她自己决定不写', raw: raw.trim().slice(0, 60) };
  }
  const content = cleanEntry(raw);
  if (!content) return { wrote: false, skipped: '模型返回空内容' };

  // 上限是软目标（用户说的：可适当超出）。给到 2 倍才管 —— 那时候请她收一次，
  // 收完不管多少都照写，绝不截断（日记最怕半句话）。
  const runaway = maxChars * 2;
  let finalContent = content;
  if (content.length > runaway) {
    log(`这次写太多了（${content.length} 字 > ${runaway}），请她收一次`);
    const again = await callModel([
      { role: 'system', content: '你就是这个角色本人。把刚才那段收短，只允许更短，不许加内容。' },
      { role: 'user', content: `这是你刚写下的：\n${content}\n\n太长了。用 ${maxChars} 字左右重写，保持原来的意思和语气，仍然只输出正文本身。` }
    ], { maxTokens: 600 });
    const shortened = cleanEntry(String(again?.message?.content ?? ''));
    if (shortened && !isSkip(shortened)) finalContent = shortened;
  }

  try {
    const entry = appendOne({ content: finalContent, mood: '', at: now, source, mode });
    return { wrote: true, entry };
  } catch (error) {
    return { wrote: false, skipped: String(error?.message ?? error) };
  }
}

// ── 定时"起念头"（backstop）──────────────────────────────────────────────
async function tick() {
  const s = settings();
  if (s.enabled === false || s.impulseEnabled !== true) return;
  if (!inActiveWindow()) return;
  try {
    const r = await consider({ source: 'timer' });
    lastDecision = { at: Date.now(), wrote: r.wrote, reason: r.skipped || '', day: dayKeyOf(Date.now()) };
    if (r.wrote && s.sendEnabled === true) await sendEntry(r.entry);
    if (s.debug === true) log(`定时检查：${r.wrote ? '写了' : '没写（' + r.skipped + '）'}`);
  } catch (error) {
    lastError = String(error?.message ?? error);
    warn(`起念头失败：${lastError}`);
  }
}

/**
 * 「现在要不要写点什么」的入口（挂 after-response，见下面 hooks）。
 *
 * ⚠️ 为什么必须异步派发、绝不在钩子里 await：
 *    orchestrator.js 里 `await skillManager.runHook('after-response', …)` 是**串在
 *    回复主流程里的**。在钩子里同步跑一次模型调用，会把回复本身推迟几秒；
 *    而写日记这种慢动作被主流程超时打断，就会留下"半截状态"。
 *    所以钩子只做一件事：派发一个定时器，剩下的自己跑。
 */
function scheduleConsider({ source = 'reply' } = {}) {
  const s = settings();
  if (s.enabled === false || s.impulseEnabled !== true) return;
  if (!inActiveWindow()) return;
  if (!lastActivityAt || Date.now() - lastActivityAt > 30 * 60000) return;   // 半小时内没人说话就不必
  const delayMs = Math.max(0, Number(s.replyDelaySeconds ?? 30) * 1000);
  const t = setTimeout(() => {
    (async () => {
      const r = await consider({ source });
      lastDecision = { at: Date.now(), wrote: r.wrote, reason: r.skipped || '', day: dayKeyOf(Date.now()) };
      if (r.wrote && settings().sendEnabled === true) await sendEntry(r.entry);
      if (settings().debug === true) log(`回话后检查：${r.wrote ? '写了' : '没写（' + r.skipped + '）'}`);
    })().catch((error) => {
      lastError = String(error?.message ?? error);
      warn(`起念头失败：${lastError}`);
    });
  }, Math.max(0, delayMs));
  t.unref?.();
}

export const hooks = {
  /**
   * 每回一次话，就是一次"她刚从那段对话里出来"的时机。
   * 这里只记时间 + 派发，不做任何慢活（见 scheduleConsider 的注释）。
   */
  async 'after-response'(ctx = {}) {
    try {
      lastActivityAt = Date.now();
      scheduleConsider({ source: 'reply' });
    } catch { /* 钩子出错绝不能影响回复 */ }
  }
};

// ── 可选：写好后发一份给主人 ─────────────────────────────────────────────
function ownerTarget(s) {
  const explicit = String(s.sendTo || '').trim();
  if (/^(private|group):\d+$/.test(explicit)) return explicit;
  try {
    const ids = String(getConfig()?.skills?.['owner-identity']?.ids || '').split(/[,，\s]+/).filter(Boolean);
    if (ids.length) return `private:${ids[0]}`;
  } catch { /* 没配主人就不发 */ }
  return '';
}
function onebotClient() {
  if (ob) return ob;
  const sl = (getConfig() || {}).snowluma || {};
  ob = new OneBotClient({ wsUrl: sl.wsUrl, httpUrl: sl.httpUrl, accessToken: sl.accessToken, httpToken: sl.httpAccessToken || sl.accessToken });
  return ob;
}
async function sendEntry(entry) {
  const target = ownerTarget(settings());
  if (!target) return { ok: false, skipped: '没找到发送对象' };
  const [kind, id] = target.split(':');
  try {
    await onebotClient().sendText(kind, id, `${entry.content}`);
    return { ok: true, target };
  } catch (error) {
    lastError = String(error?.message ?? error);
    warn(`发送失败：${lastError}`);
    return { ok: false, error: lastError };
  }
}

// ── 生命周期 ─────────────────────────────────────────────────────────────
export function setup(apiIn) {
  api = apiIn;
  ensureDir();

  api.registerTool({
    id: 'write_one',
    name: '在本子上写一条',
    description: '想记点什么的时候，往自己的日记本上写一条。想写一两句就一两句，想摊开写一长段也行。',
    category: 'system',
    icon: '✍️',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '要写下来的那一两句，具体一点，不要总结。' },
        mood: { type: 'string', description: '（可选）一个词的当下感觉，比如 还行 / 有点闷 / 挺好。不写也行。' }
      },
      required: ['content']
    },
    async execute(_ctx, args) {
      const s = settings();
      if (s.enabled === false) return { content: '日记本现在是合上的。', isError: true };
      try {
        const entry = appendOne({ content: args?.content, mood: args?.mood, source: 'tool' });
        if (s.sendEnabled === true) await sendEntry(entry);
        return { content: `写下了：${entry.time}${entry.mood ? ' · ' + entry.mood : ''}\n${entry.content}` };
      } catch (error) {
        return { content: `没写进去：${String(error?.message ?? error)}`, isError: true };
      }
    }
  });

  api.registerTool({
    id: 'recent_diary',
    name: '翻自己的日记本',
    description: '看看自己最近写过什么、或者某一天写了什么。适用：主人问「你日记里写了什么」「前几天记了啥」。',
    category: 'system',
    icon: '📖',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '（可选）某一天，YYYY-MM-DD。' },
        limit: { type: 'number', description: '（可选）看最近几条，默认 8。' }
      }
    },
    async execute(_ctx, args) {
      const all = readAll();
      if (!all.length) return { content: '本子还是空的。' };
      const day = String(args?.date ?? '').trim();
      if (day) {
        const hit = all.filter((e) => (e.time || '').startsWith(day));
        if (!hit.length) return { content: `${day} 那天没写。` };
        return { content: hit.map((e) => `${e.time}${e.mood ? ' · ' + e.mood : ''}：${e.content}`).join('\n') };
      }
      const limit = Math.max(1, Math.min(50, Number(args?.limit) || Number(settings().maxRead) || 8));
      return { content: all.slice(-limit).map((e) => `${e.time}${e.mood ? ' · ' + e.mood : ''}：${e.content}`).join('\n') };
    }
  });

  log(`日记本：${diaryFile()}`);
  return { ok: true };
}

export function activate() {
  if (timer) return;
  const s = settings();
  if (s.enabled === false || s.impulseEnabled !== true) {
    log('已装配（"她自己想写"是关的：只提供写一条 / 翻日记两个动作）');
    return;
  }
  const every = Math.max(5, Number(s.impulseIntervalMinutes) || 120);
  timer = setInterval(() => { tick().catch(() => {}); }, every * 60000);
  timer.unref?.();
  log(`已装配：主要时机是"她刚回完话"之后；另有每 ${every} 分钟一次的兜底检查（活跃时段 ${s.activeFrom}~${s.activeTo}）`);
}

export function deactivate() {
  if (timer) { clearInterval(timer); timer = null; }
  try { ob?.close?.(); } catch { /* ignore */ }
  ob = null;
}

export function dispose() { deactivate(); }

export const providers = {
  'diary.status': () => {
    const s = settings();
    const all = readAll();
    const mood = all.slice(-12).filter((e) => e.mode);
    return {
      ok: true,
      enabled: s.enabled !== false,
      file: diaryFile(),
      total: all.length,
      today: entriesToday(all).length,
      maxPerDay: s.maxPerDay,
      impulseEnabled: s.impulseEnabled === true,
      inActiveWindow: inActiveWindow(),
      recentModes: mood.map((e) => e.mode),
      last: all.slice(-1)[0] || null,
      lastDecision,
      lastError
    };
  },
  'diary.read': (args = {}) => {
    const all = readAll();
    const day = String(args?.day || args?.date || '').trim();
    if (day) return { ok: true, day, entries: all.filter((e) => (e.time || '').startsWith(day)) };
    const limit = Math.max(1, Math.min(50, Number(args?.limit) || Number(settings().maxRead) || 8));
    return { ok: true, entries: all.slice(-limit) };
  },
  'diary.append': (args = {}) => {
    try {
      const entry = appendOne({ content: args?.content, mood: args?.mood, source: args?.source || 'provider' });
      return { ok: true, entry };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  },
  'diary.consider': async (args = {}) => {
    try { return { ok: true, ...(await consider({ source: args?.source || 'provider' })) }; } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }
};
