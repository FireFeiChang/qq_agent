/**
 * 她的内心世界（her-inner）—— QQ Agent 插件（确定性型 / plugins/）
 *
 * ── 这个插件做什么 ────────────────────────────────────────────────────────
 * 在控制台「会话」页后面加一个**同风格的页面**，专门看两件事：
 *   · 左栏「她的内心世界」：今天的心情底色、此刻在琢磨什么、心事时间线、欲望值、
 *     身体与亲密状态（敏感度/反应强度/最近一次反应）、对你的情绪与关系、好感度。
 *   · 右栏「她做的事情」：今天的作息时间轴（吃到什么/玩到什么/出门遇到什么/宅家做了什么）、
 *     今天真正说出去的话、她主动开口的记录、往日生活留档、近期事件（记忆块摘要）。
 * 全部**中文**显示，**只读**——不写任何其它插件的数据。
 *
 * ── 宿主没有"插件加路由/页面"的扩展点，所以走两条既有机制 ──────────────────
 *   ① 数据：静态路由只服务 <app>/ui/ 下的文件（src/app.js 的静态段，含 .json）。
 *      于是插件把汇总好的快照原子写到 <app>/ui/her-inner/state.json，页面 fetch
 *      `/her-inner/state.json` 读它（CSP 的 connect-src 'self' 放行）。
 *   ② 页面：控制台的页签机制是「nav 里一个 data-tab 按钮 + main 里一个
 *      id="view-<name>" 段」（见 ui/app/00-core.js 的 switchTab）。所以插件把页面
 *      脚本复制到 <app>/ui/her-inner/ui.js，并在 ui/index.html 里插入
 *      按钮/段/script 三处（幂等；首次改动前备份 index.html）。
 *      插件自身不改任何核心 js —— 只动 index.html 这一个静态壳，且随时可回退。
 *
 * ── 数据来源（全部只读，缺哪项就少显示哪项并在"数据来源"里注明）────────────
 *   data/her-life.json      她的生活：今天作息 / 心情 / 心事 / 生活日志 / 主动记录
 *   data/desire-state.json  欲望值（按主人的档位阈值换算档名）
 *   data/intimacy.json      亲密模式：敏感度、反应强度（懒结算）、最近一次身体反应
 *   data/bond.json          关系与好感：当下情绪轴 + 关系深度轴（六级含「伴侣」，主人默认最高）
 *   data/silence-ping.json  主动私信：上次主动说了什么、累计次数
 *   data/messages/private_<QQ>.json  今天她说出去的话（真凭实据）
 *   data/memory-v2/chunks/  近期事件（按小时块的摘要）
 *
 * ── 硬约束（照 her-life / desire / silence-ping 的规矩）───────────────────
 *   · 钩子里只做本地读 + 写自己那份快照（防抖），不发消息、不请求网络、不调模型
 *   · available() 同步返回；配置执行时现读
 *   · 快照原子写；index.html 打补丁幂等 + 备份 + 失败只告警不抛错
 *   · 关掉「自动维护控制台页面」后一个字节都不再写 ui/
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig } from '../../src/config.js';

/* ═══════════════════════════ 路径 ═══════════════════════════ */

const HERE = path.dirname(fileURLToPath(import.meta.url));          // …/plugins/her-inner
const APP_ROOT = path.resolve(HERE, '..', '..');                    // …/resources/app
const UI_DIR = path.join(APP_ROOT, 'ui');
const UI_EXT_DIR = path.join(UI_DIR, 'her-inner');                  // 页面脚本 + 快照
const UI_JS_SRC = path.join(HERE, 'ui', 'ui.js');                   // 插件自带的页面脚本
const UI_JS_DEST = path.join(UI_EXT_DIR, 'ui.js');
const SNAPSHOT_FILE = path.join(UI_EXT_DIR, 'state.json');
const INDEX_FILE = path.join(UI_DIR, 'index.html');
const INDEX_BAK = path.join(UI_DIR, 'index.html.her-inner.bak');

/** 数据目录：与其它插件同一套推导（环境变量 > 自己往上推 > 兜底）。 */
const DATA_DIR = (() => {
  const fromEnv = String(process.env?.QQ_AGENT_DATA_DIR ?? '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  const suffix = /^\d+$/.test(String(process.env?.QQ_AGENT_PROFILE ?? '')) ? `-${process.env.QQ_AGENT_PROFILE}` : '';
  const guess = path.resolve(APP_ROOT, '..', '..', `data${suffix}`);          // 打包版：<安装根>/data
  if (fs.existsSync(path.join(guess, 'config.json')) || fs.existsSync(path.join(guess, 'messages'))) return guess;
  const guess2 = path.join(APP_ROOT, `data${suffix}`);                        // 开发版：resources/app/data
  if (fs.existsSync(path.join(guess2, 'config.json')) || fs.existsSync(path.join(guess2, 'messages'))) return guess2;
  return guess;
})();

const BUILD_TAG = 'v1.0.0';
const LOG_TAG = '她的内心世界';
const SKILL_ID = 'her-inner';
const BJ_OFFSET_MS = 8 * 3600 * 1000;
const TAB_NAME = 'her-inner';

const DEFAULTS = {
  enabled: true,
  ownerQq: '',
  refreshSeconds: 45,
  uiExtension: true,
  maxItems: 20
};

const DESIRE_TITLES = ['平静', '发热', '渴望', '忍不住', '难耐', '失守', '顶点'];
const FAVOR_MOODS = ['敌意', '厌烦', '平静', '友好', '亲近'];
const FAVOR_BONDS = ['陌生', '眼熟', '熟人', '老友', '挚友', '伴侣'];   // bond 的六级（伴侣为主人专属）
const AFFINITY_TITLES = ['陌生', '眼熟', '熟人', '老友', '挚友', '伴侣'];

let api = null;
let timer = null;
let refreshTimer = null;
let lastSnapshotAt = 0;
let lastBuildInfo = { sources: [], missing: [], chars: 0 };

/* ═══════════════════════════ 日志 ═══════════════════════════ */

const stripTag = (t) => String(t).replace(/^她的内心世界[:：]?\s*/, '');
let log = (text) => { try { api?.log?.(text); } catch { /* ignore */ } };
let warn = (text) => { try { api?.warn?.(text); } catch { /* ignore */ } };
let loggerReady = false;
async function ensureLogger() {
  if (loggerReady) return;
  try {
    const { logger } = await import('../../src/logger.js');
    if (logger?.info) {
      log = (text) => { try { logger.info(LOG_TAG, stripTag(text)); } catch { /* ignore */ } };
      warn = (text) => { try { logger.warn(LOG_TAG, stripTag(text)); } catch { /* ignore */ } };
    }
  } catch { /* 拿不到就用 api.log */ }
  loggerReady = true;
}

/* ═══════════════════════════ 小工具 ═══════════════════════════ */

const num = (v, dflt, min = -Infinity, max = Infinity) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
};
const cap = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n)}…` : String(s ?? ''));

const dayKeyOf = (ts = Date.now()) => {
  const d = new Date(ts + BJ_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};
const hhmm = (ts) => (Number(ts) > 0 ? new Date(Number(ts) + BJ_OFFSET_MS).toISOString().slice(11, 16) : '');
const stamp = (ts) => {
  if (!(Number(ts) > 0)) return '';
  const d = new Date(Number(ts) + BJ_OFFSET_MS);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
};
const weekdayCnOf = (ts = Date.now()) => '日一二三四五六'[new Date(Number(ts) + BJ_OFFSET_MS).getUTCDay()];

function timeOfDayOf(ts = Date.now()) {
  const h = new Date(Number(ts) + BJ_OFFSET_MS).getUTCHours();
  if (h < 5) return '凌晨';
  if (h < 8) return '清晨';
  if (h < 11) return '上午';
  if (h < 13) return '中午';
  if (h < 17) return '下午';
  if (h < 19) return '傍晚';
  if (h < 23) return '晚上';
  return '深夜';
}

function agoLabel(ts, now = Date.now()) {
  // ⚠️ 必须先挡 ts<=0：0 表示"还没发生过"，直接算差值会得出「20739 天前」这种鬼话
  if (!(Number(ts) > 0)) return '';
  const d = now - Number(ts);
  if (!Number.isFinite(d) || d <= 0) return '';
  const min = Math.floor(d / 60000);
  if (min < 2) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

function settings() {
  const raw = (typeof api?.config === 'function' ? api.config() : null) || {};
  const s = { ...DEFAULTS };
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) continue;
    if (typeof DEFAULTS[k] === 'number' && typeof v === 'string') {
      const n = Number(v);
      s[k] = Number.isFinite(n) ? n : DEFAULTS[k];
      continue;
    }
    s[k] = v;
  }
  return s;
}

function readJson(file, fallback = null) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const j = JSON.parse(text);
    return j && typeof j === 'object' ? j : fallback;
  } catch { return fallback; }
}

function parseIds(str) {
  return [...new Set(String(str ?? '').split(/[,，;；\s]+/).map((x) => x.trim().replace(/[^0-9]/g, '')).filter(Boolean))];
}

function ownerIds() {
  const own = parseIds(settings().ownerQq);
  if (own.length) return own;
  const cfg = getConfig() || {};
  const fromOwnerSkill = parseIds(cfg.skills?.soulmate?.ids);
  if (fromOwnerSkill.length) return fromOwnerSkill;
  return parseIds(cfg.skills?.bond?.ownerQq);
}

function ownerChatKey() {
  const ids = ownerIds();
  return ids.length ? `private:${ids[0]}` : '';
}

/** 阈值字符串 → 4 个递增数（格式不对回退默认）。 */
function thresholds4(raw, dflt, { positive = false } = {}) {
  let parts = String(raw ?? '').split(/[,，、\s]+/).map((x) => Number(String(x).trim())).filter((n) => Number.isFinite(n));
  // 欲望值本版是 6 个边界（0,20,45,70,90,95）；老配置的 4 个自动补上 90/95
  if (parts.length === 4 && dflt.length === 6) parts = [...parts, 90, 95];
  if (parts.length !== dflt.length) return [...dflt];
  for (let i = 1; i < parts.length; i += 1) if (parts[i] <= parts[i - 1]) return [...dflt];
  if (positive && parts[0] <= 0) return [...dflt];
  return parts;
}

/* ═══════════════════════════ 各来源采集（全部只读）═══════════════════════════ */

/** 她的生活：今天作息 / 心情 / 心事 / 生活日志 / 主动记录。 */
function collectHerLife(now) {
  const j = readJson(path.join(DATA_DIR, 'her-life.json'));
  if (!j) return null;
  const plan = j.plan && typeof j.plan === 'object' ? j.plan : null;
  const inner = j.inner && typeof j.inner === 'object' ? j.inner : {};
  const sent = j.sent && typeof j.sent === 'object' ? j.sent : {};
  const nowMin = new Date(now + BJ_OFFSET_MS).getUTCHours() * 60 + new Date(now + BJ_OFFSET_MS).getUTCMinutes();
  const events = Array.isArray(plan?.events) ? plan.events.map((e) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(e?.time || ''));
    const mins = m ? Number(m[1]) * 60 + Number(m[2]) : null;
    const whenText = mins === null ? '' : (mins <= nowMin ? '已发生' : '还没到');
    return {
      time: String(e?.time || ''),
      what: cap(String(e?.what || ''), 30),
      detail: cap(String(e?.detail || ''), 200),
      whenText
    };
  }) : [];
  return {
    dayKey: String(j.dayKey || ''),
    plan: plan ? {
      dayKey: String(plan.dayKey || ''),
      mood: cap(String(plan.mood || ''), 120),
      ongoing: Array.isArray(plan.ongoing) ? plan.ongoing.map((x) => cap(String(x), 40)) : [],
      events
    } : null,
    thinkNow: cap(String(inner.thought || ''), 200),
    thoughts: (Array.isArray(inner.history) ? inner.history : []).slice(-40).map((x) => ({
      at: Number(x?.at) || 0,
      atText: stamp(x?.at),
      ago: agoLabel(x?.at, now),
      text: cap(String(x?.thought || ''), 200)
    })),
    lifeLog: (Array.isArray(j.lifeLog) ? j.lifeLog : []).slice(-14).map((x) => ({
      dayKey: String(x?.dayKey || ''),
      summary: cap(String(x?.summary || ''), 200)
    })),
    sent: {
      dayKey: String(sent.dayKey || ''),
      dayCount: Number(sent.dayCount) || 0,
      lastText: cap(String(sent.lastText || ''), 200),
      lastAtText: stamp(sent.lastProactiveAt),
      lastAgo: agoLabel(sent.lastProactiveAt, now),
      awaiting: sent.awaiting === true
    },
    friend: {
      name: String(j.friend?.name || ''),
      lastIncomingText: cap(String(j.friend?.lastIncomingText || ''), 120),
      lastIncomingAgo: agoLabel(j.friend?.lastIncomingAt, now),
      lastSeenUserAgo: agoLabel(j.friend?.lastSeenUserAt, now)
    }
  };
}

/** 欲望值：按它自己的档位阈值换算档名（配置读不到就用默认）。 */
function collectDesire(now, chatKey) {
  const j = readJson(path.join(DATA_DIR, 'desire-state.json'));
  const rec = j?.chats?.[chatKey];
  if (!rec) return null;
  const cfg = getConfig() || {};
  const th = thresholds4(cfg.skills?.desire?.thresholds, [0, 20, 45, 70, 90, 95]);
  const value = Math.max(0, Math.min(100, Math.round(Number(rec.value) || 0)));
  const levels = Array.isArray(cfg.skills?.desire?.levels) ? cfg.skills.desire.levels : null;
  const labelOf = (i) => cap(String(levels?.[i]?.label || DESIRE_TITLES[i] || ''), 10);
  let idx = 0;
  for (let i = 0; i < th.length; i += 1) if (value >= th[i]) idx = i + 1;
  idx = Math.min(idx, DESIRE_TITLES.length - 2);          // 最高到「失守」；「顶点」只由满值触发
  const climaxUntil = Number(rec.climaxUntil) || 0;
  const refractoryUntil = Number(rec.refractoryUntil) || 0;
  const full = value >= 100;
  const climax = climaxUntil > now || full;
  // 渴望层数：每自慰高潮一次叠一层（自慰不降值），满足后清零
  const dcfg = cfg.skills?.desire || {};
  const cravingMax = Math.max(1, Math.round(Number(dcfg.cravingMax) || 10));
  const craving = Math.min(cravingMax, Math.max(0, Math.round(Number(rec.craving) || 0)));
  const lastSatisfyAt = Number(rec.lastSatisfyAt) || 0;
  const fullSince = Number(rec.fullSince) || 0;
  const sinceH = lastSatisfyAt > 0 ? (now - lastSatisfyAt) / 3600000 : (fullSince > 0 ? (now - fullSince) / 3600000 : 0);
  return {
    value,
    label: climax ? labelOf(DESIRE_TITLES.length - 1) : labelOf(idx),
    level: climax ? DESIRE_TITLES.length : idx + 1,
    climax,
    full,
    climaxRemainMin: climaxUntil > now ? Math.round((climaxUntil - now) / 60000) : 0,
    refractory: refractoryUntil > now,
    refractoryRemainMin: refractoryUntil > now ? Math.round((refractoryUntil - now) / 60000) : 0,
    baseline: Math.round(Number(rec.baseline) || 0),
    updatedAgo: agoLabel(rec.updatedAt, now),
    craving,
    cravingMax,
    masturbateCount: Math.max(0, Math.round(Number(rec.masturbateCount) || 0)),
    hoursSinceSatisfy: Math.round(sinceH * 10) / 10,
    lastSatisfyAgo: lastSatisfyAt > 0 ? agoLabel(lastSatisfyAt, now) : '',
    needMasturbate: full && sinceH >= (Number(dcfg.masturbateAfterHours) || 6)
  };
}

/** 亲密模式：敏感度 + 反应强度（与插件同一套懒结算公式）+ 最近一次身体反应。 */
function collectIntimacy(now) {
  const j = readJson(path.join(DATA_DIR, 'intimacy.json'));
  if (!j) return null;
  const cfg = getConfig() || {};
  const s = { ...DEFAULTS, ...(cfg.skills?.['intimate-mode'] || {}) };
  const sensitivity = num(s.sensitivity, 6, 1, 10);
  const band = sensitivity <= 2 ? '偏迟钝' : sensitivity <= 4 ? '正常偏克制' : sensitivity <= 6 ? '正常偏细腻' : sensitivity <= 8 ? '很敏感' : '极易过载';
  const per = num(s.decayPerHour, 12, 0, 400);
  let heat = num(j.heat, 0, 0, 100);
  const at = Number(j.heatAt) || 0;
  if (per > 0 && at > 0) heat = Math.max(0, heat - per * ((now - at) / 3600000));
  heat = Math.round(heat);
  const reacts = (Array.isArray(j.reacts) ? j.reacts : []).slice(-8).map((x) => ({
    at: Number(x?.at) || 0,
    atText: stamp(x?.at),
    ago: agoLabel(x?.at, now),
    delta: Number(x?.delta) || 0,
    note: cap(String(x?.note || ''), 80)
  }));
  const invites = j.invites && typeof j.invites === 'object' ? j.invites : {};
  return {
    enabled: s.enabled !== false,
    sensitivity,
    band,
    heat,
    lastNote: cap(String(j.lastReactNote || ''), 80),
    lastAgo: agoLabel(j.lastReactAt, now),
    reacts: reacts.reverse(),
    invites: {
      todayCount: String(invites.dayKey || '') === dayKeyOf(now) ? Number(invites.count) || 0 : 0,
      lastText: cap(String(invites.lastText || ''), 120),
      lastAgo: agoLabel(invites.lastAt, now)
    }
  };
}

/** 关系与好感（bond 插件）：情绪轴 + 关系深度轴（六级，主人恒为「伴侣」）。 */
function collectFavor(now, ownerId) {
  const j = readJson(path.join(DATA_DIR, 'bond.json'));
  const p = j?.people?.[String(ownerId || '')];
  if (!p) return null;
  const cfg = getConfig() || {};
  const fc = cfg.skills?.bond || {};
  const score = Math.max(-100, Math.min(100, Math.round(Number(p.score) || 0)));
  const bond = Math.max(0, Math.round(Number(p.bond) || 0));
  const mt = thresholds4(fc.moodThresholds, [-60, -20, 20, 60]);
  const bt = thresholds4(fc.bondThresholds, [50, 200, 500, 1000, 2000], { positive: true });
  const moodIdx = score <= mt[0] ? 0 : score <= mt[1] ? 1 : score <= mt[2] ? 2 : score <= mt[3] ? 3 : 4;
  const isOwner = parseIds(fc.ownerQq).includes(String(ownerId || ''));
  const bondIdx = isOwner ? 5
    : (bond < bt[0] ? 0 : bond < bt[1] ? 1 : bond < bt[2] ? 2 : bond < bt[3] ? 3 : bond < bt[4] ? 4 : 4);
  return {
    moodName: FAVOR_MOODS[moodIdx],
    moodScore: score,
    bondName: FAVOR_BONDS[bondIdx],
    bond,
    isOwnerTop: isOwner,
    updatedAgo: agoLabel(p.updatedAt, now)
  };
}

/**
 * 群友好感度 —— 已退休。
 * 原来读的是旧 affinity 插件的存档（全员 1 分＝陌生，等于一个走不动的旧轴），
 * 现在群友的关系深度统一由 bond「关系与好感」记在 data/bond.json 里，
 * 上面 collectFavor 读的就是同一份数据，页面不再重复一块。
 */
function collectAffinity() {
  return null;
}

/** 主动私信（silence-ping）的记录。 */
function collectSilencePing(now, chatKey) {
  const j = readJson(path.join(DATA_DIR, 'silence-ping.json'));
  const f = j?.friends?.[chatKey];
  if (!f) return null;
  return {
    lastText: cap(String(f.lastProactiveText || f.lastMsgText || ''), 120),
    lastAgo: agoLabel(f.lastProactiveAt || f.lastMsgAt, now),
    lastAtText: stamp(f.lastProactiveAt || f.lastMsgAt),
    replied: f.replied === true,
    sentCount: Number(f.sentCount) || 0,
    todayCount: Number(j.dayCount) || 0
  };
}

/** 今天她说出去的话（真凭实据，来自聊天存档里 self 的消息）。 */
function collectSaidToday(now, chatKey, limit) {
  const m = /^(group|private)[:_](\d+)$/.exec(String(chatKey || ''));
  if (!m) return [];
  const j = readJson(path.join(DATA_DIR, 'messages', `${m[1]}_${m[2]}.json`));
  const list = Array.isArray(j?.messages) ? j.messages : [];
  const today = dayKeyOf(now);
  return list
    .filter((x) => x?.self === true && dayKeyOf(Number(x?.ts) || 0) === today)
    .slice(-limit)
    .map((x) => ({
      at: Number(x?.ts) || 0,
      atText: hhmm(x?.ts),
      text: cap(String(x?.text || '（非文字消息）'), 160),
      kind: '她发出的'
    }))
    .reverse();
}

/** 近期事件：memory-v2 小时块摘要（最近几块）。 */
function collectRecentChunks(chatKey, limit) {
  const m = /^(group|private)[:_](\d+)$/.exec(String(chatKey || ''));
  if (!m) return [];
  const dir = path.join(DATA_DIR, 'memory-v2', 'chunks');
  const prefix = `hour_${m[1]}_${m[2]}_`;
  try {
    const files = fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort().slice(-limit);
    return files.map((f) => {
      const j = readJson(path.join(dir, f), {});
      return {
        hourKey: String(j?.hourKey || ''),
        timeOfDay: String(j?.timeOfDay || ''),
        summary: cap(String(j?.summary || ''), 200),
        when: Number(j?.when) || 0
      };
    }).reverse();
  } catch { return []; }
}

/* ═══════════════════════════ 快照 ═══════════════════════════ */

function buildSnapshot() {
  const s = settings();
  const now = Date.now();
  const chatKey = ownerChatKey();
  const ownerId = chatKey ? chatKey.split(':')[1] : '';
  const limit = num(s.maxItems, 20, 1, 200);

  const sources = [];
  const missing = [];
  const life = collectHerLife(now);
  if (life) sources.push('她的生活'); else missing.push('她的生活（data/her-life.json）');
  const desire = collectDesire(now, chatKey);
  if (desire) sources.push('欲望值'); else missing.push('欲望值（还没有这个会话的记录）');
  const intimacy = collectIntimacy(now);
  if (intimacy) sources.push('亲密模式'); else missing.push('亲密模式（data/intimacy.json）');
  const favor = collectFavor(now, ownerId);
  if (favor) sources.push('好感与情绪'); else missing.push('好感与情绪（还没有主人这个人的记录）');
  const affinity = collectAffinity(now, chatKey, ownerId);
  if (affinity) sources.push('群友好感度'); else missing.push('群友好感度（还没有这个会话的记录）');
  const ping = collectSilencePing(now, chatKey);
  if (ping) sources.push('主动私信'); else missing.push('主动私信（还没有记录）');
  const said = collectSaidToday(now, chatKey, limit);
  if (said.length) sources.push('今天的聊天存档'); else missing.push('今天的聊天存档（今天还没说过话）');
  const chunks = collectRecentChunks(chatKey, Math.min(6, limit));
  if (chunks.length) sources.push('近期事件（记忆块）'); else missing.push('近期事件（还没有记忆块）');

  // 主动开口汇总：把几个插件的"她主动说过的话"并成一条时间线
  const proactive = [];
  if (life?.sent?.lastAtText) proactive.push({ source: '她的生活', atText: life.sent.lastAtText, ago: life.sent.lastAgo, text: life.sent.lastText, extra: `今天 ${life.sent.dayCount} 条${life.sent.awaiting ? ' · 他还没回' : ''}` });
  if (intimacy?.invites?.lastAgo) proactive.push({ source: '亲密模式', atText: '', ago: intimacy.invites.lastAgo, text: intimacy.invites.lastText, extra: `今天 ${intimacy.invites.todayCount} 次` });
  if (ping?.lastAgo) proactive.push({ source: '主动私信', atText: ping.lastAtText, ago: ping.lastAgo, text: ping.lastText, extra: `累计 ${ping.sentCount} 次${ping.replied ? ' · 他回过' : ' · 还没回'}` });

  return {
    generatedAt: now,
    generatedAtText: `${stamp(now)}（${timeOfDayOf(now)}）`,
    todayText: `${dayKeyOf(now)} 星期${weekdayCnOf(now)}`,
    enabled: s.enabled !== false,
    uiExtension: s.uiExtension !== false,
    refreshSeconds: num(s.refreshSeconds, 45, 15, 600),
    owner: { chatKey, id: ownerId, name: life?.friend?.name || '' },
    inner: {
      mood: life?.plan?.mood || '',
      ongoing: life?.plan?.ongoing || [],
      thinkNow: life?.thinkNow || '',
      thoughts: (life?.thoughts || []).slice(-limit).reverse(),
      desire,
      body: intimacy ? {
        sensitivity: intimacy.sensitivity,
        band: intimacy.band,
        heat: intimacy.heat,
        lastNote: intimacy.lastNote,
        lastAgo: intimacy.lastAgo,
        reacts: intimacy.reacts.slice(0, 6)
      } : null,
      favor,
      affinity,
      friend: life?.friend || null
    },
    doing: {
      plan: life?.plan || null,
      planReady: Boolean(life?.plan),
      saidToday: said,
      proactive,
      lifeLog: (life?.lifeLog || []).slice(-7).reverse(),
      recentEvents: chunks
    },
    sources,
    missing
  };
}

function writeSnapshot(snapshot) {
  try {
    fs.mkdirSync(UI_EXT_DIR, { recursive: true });
    const json = JSON.stringify(snapshot, null, 1);
    const tmp = `${SNAPSHOT_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, SNAPSHOT_FILE);
    lastSnapshotAt = Date.now();
    lastBuildInfo = { sources: snapshot.sources, missing: snapshot.missing, chars: json.length };
    return true;
  } catch (e) {
    warn(`写快照失败（页面会显示为空）：${e?.message ?? e}`);
    return false;
  }
}

/** 汇总 + 落盘（防抖由调用方控制）。 */
function refreshSnapshot() {
  const s = settings();
  if (s.enabled === false) return false;
  return writeSnapshot(buildSnapshot());
}

/* ═══════════════════════════ 控制台页面（UI 扩展）═══════════════════════════ */

const MARK_TAB = `data-tab="${TAB_NAME}"`;
const MARK_VIEW = `id="view-${TAB_NAME}"`;
const MARK_SCRIPT = `src="/her-inner/ui.js"`;

/** 把插件自带的页面脚本复制到 ui/her-inner/（内容不同才写）。 */
function syncPageScript() {
  try {
    if (!fs.existsSync(UI_JS_SRC)) return { ok: false, reason: `插件缺少页面脚本：${UI_JS_SRC}` };
    fs.mkdirSync(UI_EXT_DIR, { recursive: true });
    const src = fs.readFileSync(UI_JS_SRC);
    let same = false;
    try { same = fs.readFileSync(UI_JS_DEST).equals(src); } catch { same = false; }
    if (!same) {
      const tmp = `${UI_JS_DEST}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, src);
      fs.renameSync(tmp, UI_JS_DEST);
    }
    return { ok: true, copied: !same };
  } catch (e) {
    return { ok: false, reason: e?.message ?? String(e) };
  }
}

/**
 * 幂等地把页签插进 ui/index.html：
 *   ① nav 里加 <button class="tab" data-tab="her-inner">她的内心</button>（会话之后）
 *   ② main 里加 <section id="view-her-inner" class="view">…</section>（存档之前）
 *   ③ </body> 前加 <script defer src="/her-inner/ui.js"></script>
 * 首次改动前备份；三处各按标记判断，缺哪处补哪处。
 */
function patchIndexHtml() {
  let text;
  try {
    text = fs.readFileSync(INDEX_FILE, 'utf8');
  } catch (e) {
    return { ok: false, reason: `读不到 ui/index.html：${e?.message ?? e}` };
  }
  const needTab = !text.includes(MARK_TAB);
  const needView = !text.includes(MARK_VIEW);
  const needScript = !text.includes(MARK_SCRIPT);
  if (!needTab && !needView && !needScript) return { ok: true, changed: false };

  // 先把三处都拼好（任何一处锚点对不上就直接放弃，不做半截修改）
  let next = text;
  if (needTab) {
    // ⚠️ 不能用精确字符串当锚点：默认页签是 class="tab active"，会漏匹配（踩过一次）
    const m = /<button[^>]*data-tab="sessions"[^>]*>[^<]*<\/button>/.exec(next);
    if (!m) return { ok: false, reason: 'index.html 里找不到「会话」页签锚点（宿主版本可能变了），未做修改' };
    next = next.replace(m[0], `${m[0]}\n    <button class="tab" ${MARK_TAB}>她的内心</button>`);
  }
  if (needView) {
    // 放在「会话视图」之后、「存档视图」之前 —— 即"会话页后面"
    const anchor = '    <!-- 存档视图 -->';
    if (!next.includes(anchor)) return { ok: false, reason: 'index.html 里找不到「存档视图」锚点，未做修改' };
    const block = [
      '    <!-- 她的内心世界：由插件 her-inner 注入（页面脚本 ui/her-inner/ui.js，数据 ui/her-inner/state.json）。',
      '         想回退：删掉这段与上面的页签、body 末尾的 script，或直接用 ui/index.html.her-inner.bak 覆盖。 -->',
      `    <section ${MARK_VIEW} class="view">`,
      '      <aside class="list-pane">',
      '        <div class="list-head muted">她的内心世界</div>',
      '        <div id="her-inner-side" class="her-inner-scroll"><div class="empty-hint">正在读取…</div></div>',
      '      </aside>',
      '      <div class="detail-pane">',
      '        <div id="her-inner-main"><div class="empty-hint">正在读取她今天做的事…</div></div>',
      '      </div>',
      '    </section>',
      ''
    ].join('\n');
    next = next.replace(anchor, `${block}${anchor}`);
  }
  if (needScript) {
    const anchor = '</body>';
    if (!next.includes(anchor)) return { ok: false, reason: 'index.html 里找不到 </body>，未做修改' };
    next = next.replace(anchor, `  <script defer ${MARK_SCRIPT}></script>\n${anchor}`);
  }

  // 锚点全部通过 → 才备份 + 落盘
  try {
    if (!fs.existsSync(INDEX_BAK)) fs.copyFileSync(INDEX_FILE, INDEX_BAK);
    const durable = path.join(DATA_DIR, 'her-inner');
    fs.mkdirSync(durable, { recursive: true });
    const original = path.join(durable, 'index.html.original');
    if (!fs.existsSync(original)) fs.copyFileSync(INDEX_FILE, original);
  } catch (e) {
    warn(`备份 index.html 失败（仍会继续打补丁）：${e?.message ?? e}`);
  }

  try {
    const tmp = `${INDEX_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, next, 'utf8');
    fs.renameSync(tmp, INDEX_FILE);
    log(`已在控制台插入「她的内心」页签（备份：ui/index.html.her-inner.bak）—— 刷新页面即可看到。`);
    return { ok: true, changed: true };
  } catch (e) {
    return { ok: false, reason: `写 index.html 失败：${e?.message ?? e}` };
  }
}

/** 维护页面（脚本 + 页签）。关掉 uiExtension 时一个字节都不动。 */
function ensureUiExtension() {
  const s = settings();
  if (s.uiExtension === false) return { ok: true, skipped: '已关闭自动维护控制台页面' };
  const a = syncPageScript();
  if (!a.ok) { warn(`同步页面脚本失败：${a.reason}`); return { ok: false, reason: a.reason }; }
  const b = patchIndexHtml();
  if (!b.ok) { warn(`注入页签失败（页面脚本已就位，可手动加页签）：${b.reason}`); return { ok: false, reason: b.reason }; }
  return { ok: true, changed: b.changed || a.copied };
}

/* ═══════════════════════════ 定时刷新 / 生命周期 ═══════════════════════════ */

let debounceTimer = null;
function scheduleRefresh() {
  if (debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    try { refreshSnapshot(); } catch { /* ignore */ }
  }, 2000);
  debounceTimer.unref?.();
}

function startLoop() {
  const s = settings();
  if (s.enabled === false) return false;
  const periodMs = num(s.refreshSeconds, 45, 15, 600) * 1000;
  if (!timer) {
    timer = setInterval(() => {
      try { refreshSnapshot(); } catch (e) { warn(`刷新快照出错（不影响运行）：${e?.message ?? e}`); }
    }, periodMs);
    timer.unref?.();
  }
  // 页签自愈：宿主更新会整体替换 ui/，这里定期确认页签还在（很便宜：读一个文件 + includes）
  if (!refreshTimer) {
    refreshTimer = setInterval(() => {
      try { ensureUiExtension(); } catch { /* ignore */ }
    }, 5 * 60 * 1000);
    refreshTimer.unref?.();
  }
  return true;
}

function stopLoop() {
  if (timer) { clearInterval(timer); timer = null; }
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
}

export async function setup(a) {
  api = a;
  await ensureLogger();
  const ui = ensureUiExtension();
  const ok = refreshSnapshot();
  const s = settings();
  const ids = ownerIds();
  log(`已加载（${BUILD_TAG}）：页面快照 ${ok ? '已生成' : '生成失败'}（${SNAPSHOT_FILE}）；`
    + `控制台页签 ${s.uiExtension === false ? '未启用自动维护' : (ui.ok ? (ui.changed ? '已注入' : '已就位') : `注入失败（${ui.reason}）`)}；`
    + `刷新间隔 ${num(s.refreshSeconds, 45, 15, 600)} 秒；`
    + `主人 ${ids.length ? `private:${ids[0]}` : '（未读到 → 页面只显示与全局相关的部分）'}`);
  startLoop();
}

export function available() {
  return settings().enabled !== false;
}

export function activate() {
  ensureUiExtension();
  refreshSnapshot();
  startLoop();
}

export function deactivate() {
  stopLoop();
}

export function dispose() {
  stopLoop();
}

export const hooks = {
  /** 会话被唤醒时顺手刷新快照（本地读，防抖合批）。 */
  'before-context'() {
    try { scheduleRefresh(); } catch { /* ignore */ }
  },
  /** 每轮响应后刷新（她的心事/身体/说过的话通常在这一刻变化）。 */
  'after-response'() {
    try { scheduleRefresh(); } catch { /* ignore */ }
  }
};

export const providers = {
  'status.her-inner': () => {
    const s = settings();
    const snap = readJson(SNAPSHOT_FILE);
    return {
      icon: '🫧',
      title: '她的内心世界',
      priority: 62,
      lines: [
        ['状态', s.enabled === false ? '已关闭（不生成快照）' : '运行中（控制台「她的内心」页签）'],
        ['页面文件', `ui/her-inner/ui.js + state.json${s.uiExtension === false ? '（不再自动维护）' : ''}`],
        ['快照更新时间', lastSnapshotAt ? `${stamp(lastSnapshotAt)}（${agoLabel(lastSnapshotAt)}）` : '还没生成'],
        ['刷新间隔', `${num(s.refreshSeconds, 45, 15, 600)} 秒（另有会话变化时的即时刷新）`],
        ['读到的来源', lastBuildInfo.sources.length ? lastBuildInfo.sources.join(' · ') : '（无）'],
        ['缺的来源', lastBuildInfo.missing.length ? lastBuildInfo.missing.join(' · ') : '（无）'],
        ['快照大小', lastBuildInfo.chars ? `${(lastBuildInfo.chars / 1024).toFixed(1)} KB` : '-'],
        ['主人', snap?.owner?.chatKey || '（未确定）'],
        ['只读', '本插件只读各插件存档，不改任何数据；关掉自动维护后不写 ui/ 任何文件']
      ]
    };
  }
};

export const internals = {
  BUILD_TAG,
  DATA_DIR,
  UI_DIR,
  SNAPSHOT_FILE,
  INDEX_FILE,
  INDEX_BAK,
  settings,
  ownerIds,
  ownerChatKey,
  buildSnapshot,
  writeSnapshot,
  refreshSnapshot,
  ensureUiExtension,
  patchIndexHtml,
  syncPageScript,
  collectHerLife,
  collectDesire,
  collectIntimacy,
  collectFavor,
  collectAffinity,
  collectSilencePing,
  collectSaidToday,
  collectRecentChunks
};
