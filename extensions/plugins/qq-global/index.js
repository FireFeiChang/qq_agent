// QQ 生活（插件 / 确定性型）
//
// 给机器人一点"自己的生活"：平时在私聊里攒说说草稿；插件每天对每个动作单独抽签，
// 抽中就在当天的活跃时段里随机挑一分钟执行（发说说 / 换头像 / 改签名）。
//
// 为什么是插件：抽不抽、什么时候抽、草稿空了要不要硬发，必须由代码决定；
// 交给模型"想起来才发"就会变成想发就发、不想发永远不发。
//
// 为什么"多天随机"用每日概率：每天的签相互独立，所以天然会出现
// "连着两天都发"和"一周安静"；概率本身就是随机程度旋钮（25% ≈ 平均四天一次）。
//
// 安全边界：
//   · 草稿箱、发表计划这些工具只在主人私聊里出现（tool.guard + 动态提示词）；
//   · 群聊里模型看不到这个插件的任何工具；
//   · dryRun 打开时只写日志、不碰 QQ 接口，方便先观察。
//
// 动作走协议端（SnowLuma）的 HTTP API：
//   POST {httpUrl}/{action}   Authorization: Bearer {httpAccessToken}

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, getConfig } from '../../src/config.js';

const SKILL_ID = 'qq-global';
// 数据目录沿用旧名：换 id 是为了能上市场（市场里 qq-life 已被占用），
// 但草稿箱、点赞去重这些状态不能因为换名就丢，所以目录名单独钉住。
const DATA_ID = 'qq-life';
const DIR = path.join(DATA_DIR, DATA_ID);
const AVATAR_DIR = path.join(DIR, 'avatars');
const STATE_FILE = path.join(DIR, 'state.json');
const TICK_MS = 60_000;
const RUN_TTL_MS = 30 * 60 * 1000;
const MAX_HISTORY = 100;

let api = null;
let log = () => {};
let warn = () => {};
let timer = null;
let busy = false;

/** sessionId → { owner, at } */
const runs = new Map();
/** 内存里的状态，tick 与工具共用 */
let state = null;

// ── 基础工具 ────────────────────────────────────────────────────────────

function conf() {
  try { return api?.config?.() || {}; } catch { return {}; }
}

function onOff(v, dflt) {
  if (v === undefined || v === null || v === '') return dflt;
  if (v === false || v === 0) return false;
  const s = String(v).trim().toLowerCase();
  if (['false', '0', 'off', 'no'].includes(s)) return false;
  if (['true', '1', 'on', 'yes'].includes(s)) return true;
  return dflt;
}

function num(v, dflt, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

function pad(n) { return String(n).padStart(2, '0'); }

function dayKeyOf(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function clockOf(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseHM(raw, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw ?? '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return fallback;
  return h * 60 + min;
}

function splitList(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\r\n,，;；]+/);
  return list.map((s) => String(s ?? '').trim()).filter(Boolean);
}

function normalizeIds(raw) {
  return splitList(raw).filter((s) => /^\d{5,15}$/.test(s));
}

function clip(s, n) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// ── 主人判定 ────────────────────────────────────────────────────────────

function isOwnerChat(chatId) {
  const manual = normalizeIds(conf().ownerIds);
  const id = String(chatId ?? '');
  if (!id) return false;
  if (manual.length) return manual.includes(id);
  try {
    const r = api?.capability?.('message.owner-check', { userId: id });
    return r?.isOwner === true;
  } catch {
    return false;
  }
}

function canUseTools(ctx) {
  if (!ctx || ctx.kind !== 'private') return false;
  const id = String(ctx.chatId ?? '');
  if (isOwnerChat(id)) return true;
  // 管理员（权限管理插件的二级权限）：工具对它可见，但敏感操作由权限插件
  // 的 tool.guard 逐次校验「主人刚批的一次性票」，没批就看不到工具。
  try {
    const t = api?.capability?.('permission.tier', { userId: id });
    return t?.tier === 'admin';
  } catch {
    return false;
  }
}

// ── 状态读写 ────────────────────────────────────────────────────────────

function blankState() {
  return {
    version: 1,
    day: '',
    plans: {},
    drafts: [],
    avatarIndex: 0,
    signatureIndex: 0,
    history: [],
    wantDraft: false,
    friendRequests: [],
    comments: []
  };
}

function ensureDir() {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { warn(`建目录失败：${e.message}`); }
}

function loadState() {
  if (state) return state;
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state = { ...blankState(), ...raw };
    if (!Array.isArray(state.drafts)) state.drafts = [];
    if (!Array.isArray(state.history)) state.history = [];
    if (!Array.isArray(state.friendRequests)) state.friendRequests = [];
    if (!Array.isArray(state.comments)) state.comments = [];
  } catch {
    state = blankState();
  }
  return state;
}

function saveState() {
  try {
    ensureDir();
    const s = state || blankState();
    if (s.history.length > MAX_HISTORY) s.history = s.history.slice(-MAX_HISTORY);
    if (s.friendRequests.length > 200) s.friendRequests = s.friendRequests.slice(-200);
    if (s.comments.length > 300) s.comments = s.comments.slice(-300);
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 1), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (e) {
    warn(`保存状态失败：${e.message}`);
  }
}

function pushHistory(action, ok, detail) {
  const s = loadState();
  s.history.push({ ts: Date.now(), action, ok: !!ok, detail: clip(detail || '', 200) });
  if (s.history.length > MAX_HISTORY) s.history = s.history.slice(-MAX_HISTORY);
}

// ── 协议端调用 ──────────────────────────────────────────────────────────

function snowlumaTarget() {
  const c = getConfig() || {};
  const httpUrl = String(c?.snowluma?.httpUrl || '').trim() || 'http://127.0.0.1:3000';
  const token = String(c?.snowluma?.httpAccessToken || c?.snowluma?.accessToken || '').trim();
  return { url: httpUrl.replace(/\/+$/, ''), token };
}

async function callAction(action, params = {}) {
  const { url, token } = snowlumaTarget();
  const f = typeof api?.fetch === 'function' ? api.fetch : globalThis.fetch;
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await f(`${url}/${action}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(20_000)
  });
  const text = await res.text().catch(() => '');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`协议端返回了非 JSON（HTTP ${res.status}）：${text.slice(0, 120)}`); }
  if (data?.status === 'failed' || (typeof data?.retcode === 'number' && data.retcode !== 0)) {
    throw new Error(`${action} 失败：${data?.message || data?.wording || `retcode=${data?.retcode}`}`);
  }
  return data?.data;
}

// ── QQ空间说说：看某人的最近说说 / 评论 ────────────────────────────────

async function qzonePostsOf(uin, limit) {
  const data = await callAction('get_qzone_msg_list', { target_uin: Number(uin), pos: 0, num: limit });
  return Array.isArray(data?.msglist) ? data.msglist : [];
}

function fmtQzoneTime(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '时间未知';
  const d = new Date(n * 1000);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 找到当前配置的 OpenAI 兼容接口（和机器人本体用同一套模型设置） */
function llmTarget() {
  const cfg = getConfig() || {};
  const a = cfg.api || {};
  let baseUrl = String(a.baseUrl || '').trim();
  let key = String(a.apiKey || '').trim();
  const providers = Array.isArray(cfg.providers) ? cfg.providers : [];
  const p = providers.find((x) => String(x?.id || '') === String(a.provider || ''));
  if (p) {
    if (!baseUrl) baseUrl = String(p.baseURL || '').trim();
    if (!key) key = String(p.apiKey || '').trim();
    if (!key) key = String((cfg.dshProviderKeys || {})[p.id] || '').trim();
  }
  const model = String(a.model || '').trim();
  if (!baseUrl || !model) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ''), key, model };
}

function cleanComment(text) {
  return String(text || '')
    .replace(/^```[\s\S]*?\n|```$/g, '')
    .replace(/^(评论|回复)\s*[:：]\s*/i, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** 看这条说说具体写了什么，让模型写一句像人说的评论 */
async function generateComment({ post, nickname = '', images = 0 }) {
  const t = llmTarget();
  if (!t) throw new Error('没有可用的模型接口（设置里没配 baseUrl/model）');
  const system = '你是 QQ 空间里一个真实、有分寸的网友。看好友的一条说说，写一句自然的评论：'
    + '口语化、简短（5~30 个字）、具体回应这条内容，可以接梗或表达感受；'
    + '不要客套话、不要"沙发/赞/不错哦"这种空评论，不要 emoji 堆砌，不要引号。只输出评论本身。';
  const user = `好友昵称：${nickname || '好友'}\n说说正文：${post}`
    + (images > 0 ? `\n（配了 ${images} 张图，你看不到图，别硬猜图里的内容）` : '');
  const f = typeof api?.fetch === 'function' ? api.fetch : globalThis.fetch;
  const res = await f(`${t.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(t.key ? { authorization: `Bearer ${t.key}` } : {})
    },
    body: JSON.stringify({
      model: t.model,
      temperature: 0.9,
      max_tokens: 80,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    }),
    signal: AbortSignal.timeout(25_000)
  });
  const text = await res.text().catch(() => '');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`模型返回了非 JSON（HTTP ${res.status}）`); }
  if (!res.ok || data?.error) {
    throw new Error(`模型调用失败：${data?.error?.message || `HTTP ${res.status}`}`);
  }
  const out = cleanComment(data?.choices?.[0]?.message?.content);
  if (!out) throw new Error('模型没写出评论');
  return out;
}

function todayComments() {
  const day = dayKeyOf();
  return (loadState().comments || []).filter((c) => dayKeyOf(new Date(Number(c.at))) === day);
}

function commentDelay() {
  const lo = num(conf().commentDelayMinMs, 3000, 500, 60_000);
  const hi = Math.max(lo, num(conf().commentDelayMaxMs, 8000, 500, 120_000));
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

async function commentTargets() {
  const c = conf();
  const list = await callAction('get_friend_list', {});
  const friends = (Array.isArray(list) ? list : []).filter((f) => f?.user_id);
  if (String(c.commentScope || 'all') === 'all') return friends;
  const allow = new Set(splitList(c.commentList));
  return friends.filter((f) => allow.has(String(f.user_id)));
}

/**
 * 自动评论一轮：按「每天最多评论几条」的额度，从好友里随机挑人，
 * 每人评论最近的 1~N 条没评过的说说，文案从文案池里随机取。
 * 只评论最新几条，不翻历史，避免几天把人家空间刷满。
 */
async function runComments({ dry = onOff(conf().dryRun, false), limit = null } = {}) {
  const c = conf();
  const res = { posted: 0, skipped: 0, dry: !!dry, errors: [], reason: '' };
  const quota = num(c.commentDailyLimit, 3, 1, 50);
  const used = todayComments().length;
  let left = Math.min(quota - used, Number.isFinite(limit) ? limit : quota);
  if (left <= 0) { res.reason = '今天的评论次数已用完'; return res; }
  if (!llmTarget()) { res.reason = '没有可用的模型接口，自动评论跳过'; return res; }

  const commented = new Set((loadState().comments || []).map((x) => String(x.tid)));
  const friends = await commentTargets();
  for (let i = friends.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [friends[i], friends[j]] = [friends[j], friends[i]];
  }
  const per = num(c.commentPerFriend, 1, 1, 5);

  for (const f of friends) {
    if (left <= 0) break;
    let items = [];
    try {
      items = (await qzonePostsOf(f.user_id, 10))
        .filter((m) => m?.tid && !m.is_private && !commented.has(String(m.tid)));
    } catch (e) {
      res.skipped += 1;
      continue;
    }
    let doneForFriend = 0;
    for (const m of items) {
      if (left <= 0 || doneForFriend >= per) break;
      const postText = String(m.content || '').trim();
      if (!postText) { res.skipped += 1; continue; }
      let text;
      try {
        text = await generateComment({
          post: postText,
          nickname: f.nickname || f.remark || '',
          images: Array.isArray(m.images) ? m.images.length : 0
        });
      } catch (e) {
        res.errors.push(`生成评论 ${f.user_id}/${m.tid}：${e.message}`);
        break;
      }
      try {
        await sleep(commentDelay());
        if (!dry) {
          await callAction('comment_qzone', { tid: String(m.tid), content: text, target_uin: Number(f.user_id) });
          const s = loadState();
          s.comments.push({ at: Date.now(), uin: String(f.user_id), tid: String(m.tid), content: text });
          saveState();
        }
        res.posted += 1;
        doneForFriend += 1;
        left -= 1;
        commented.add(String(m.tid));
      } catch (e) {
        res.errors.push(`${f.user_id}/${m.tid}：${e.message}`);
        break;
      }
    }
  }
  if (!res.posted) res.reason = res.reason || '没有可评论的新说说';
  return res;
}

// ── 头像库：从聊天图片保存 / 选用 ────────────────────────────────────────

function ensureAvatarDir() {
  try { fs.mkdirSync(AVATAR_DIR, { recursive: true }); } catch (e) { warn(`建头像库目录失败：${e.message}`); }
}

function libraryFiles() {
  try {
    ensureAvatarDir();
    return fs.readdirSync(AVATAR_DIR)
      .filter((f) => /\.(jpe?g|png|gif|webp)$/i.test(f))
      .map((f) => {
        const file = path.join(AVATAR_DIR, f);
        let st;
        try { st = fs.statSync(file); } catch { return null; }
        return { id: f, file, size: st.size, mtime: st.mtimeMs };
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function fileUrl(p) {
  return `file:///${String(p).replace(/\\/g, '/')}`;
}

function pickImageFromRow(row, index = 0) {
  const imgs = (Array.isArray(row?.media) ? row.media : [])
    .filter((m) => m && m.kind === 'image' && (m.url || m.file));
  if (!imgs.length) return null;
  const i = Math.min(Math.max(0, Number(index) || 0), imgs.length - 1);
  return imgs[i];
}

async function fetchImageBuffer(ref) {
  let url = String(ref?.url || '').trim();
  if (!url && ref?.file) {
    const data = await callAction('get_image', { file: ref.file });
    url = String(data?.url || '').trim();
  }
  if (!url) throw new Error('这张图拿不到下载地址（可能已过期，换一条消息里的图）');
  const f = typeof api?.fetch === 'function' ? api.fetch : globalThis.fetch;
  const res = await f(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`下载图片失败：HTTP ${res.status}`);
  const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('下载到的图片是空的');
  if (buf.length > 8 * 1024 * 1024) throw new Error('图片超过 8MB，不适合做头像');
  const b = buf.subarray(0, 12);
  const isJpg = b[0] === 0xFF && b[1] === 0xD8;
  const isPng = b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]));
  const isGif = b.subarray(0, 4).toString('ascii') === 'GIF8';
  const isWebp = b.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!(isJpg || isPng || isGif || isWebp)) {
    throw new Error(`下载到的不是图片（content-type=${ct || '未知'}），可能图床返回了错误页`);
  }
  return { buf, ext: isJpg ? 'jpg' : isPng ? 'png' : isGif ? 'gif' : 'webp' };
}

async function saveImageToLibrary(ref) {
  ensureAvatarDir();
  const { buf, ext } = await fetchImageBuffer(ref);
  const id = `av-${Date.now()}-${Math.floor(Math.random() * 1000)}.${ext}`;
  const file = path.join(AVATAR_DIR, id);
  fs.writeFileSync(file, buf);
  return { id, file, size: buf.length };
}

function findLibraryItem(id) {
  const key = String(id || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(key)) return null;
  return libraryFiles().find((f) => f.id === key) || null;
}

function libraryRef(file) {
  // 用 base64:// 而不是 file://：安装路径里有空格和中文，走 URL 容易被协议端
  // 当成非法路径；base64 是协议端明确支持的图片入参，最稳。
  return `base64://${fs.readFileSync(file).toString('base64')}`;
}

// ── 好友申请：监听 + 主人审批 ────────────────────────────────────────────
//
// 核心不转发 request 事件，所以这里自己开一个 OneBot WebSocket 旁路，
// 只筛 post_type=request / request_type=friend；不收消息、不影响主连接。
// 收到申请先存下来并私聊主人，主人回「同意好友 #编号」才真正调用协议端通过。

let reqWs = null;
let reqWsRetry = null;
let stopped = false;
const WS_GLOBAL_KEY = Symbol.for('qq-global.friend-ws');

function ownerList() {
  return splitList(conf().ownerIds).filter((x) => /^\d{5,15}$/.test(x));
}

function pendingFriendReqs() {
  return (loadState().friendRequests || []).filter((r) => r.status === 'pending');
}

function newReqId() {
  let id = 'fr00';
  for (let i = 0; i < 10; i++) {
    id = Math.random().toString(36).slice(2, 6);
    if (id.length >= 4 && !(loadState().friendRequests || []).some((r) => r.id === id && r.status === 'pending')) break;
  }
  return id;
}

async function sendPrivate(uid, message) {
  return callAction('send_private_msg', { user_id: Number(uid) || uid, message });
}

async function notifyFriendRequest(rec) {
  if (!onOff(conf().friendRequestNotify, true)) return false;
  const owners = ownerList();
  if (!owners.length) return false;
  const who = rec.userId && rec.userId !== '0'
    ? `QQ:${rec.userId}`
    : `QQ 未解析（协议端只给了 UID：${rec.flag}）`;
  const text = [
    `【好友申请 #${rec.id}】`,
    who,
    rec.comment ? `验证/留言：${rec.comment}` : '（没写验证）',
    `回复「同意好友 #${rec.id}」或「拒绝好友 #${rec.id}」处理。`
  ].join('\n');
  try {
    await sendPrivate(owners[0], text);
    return true;
  } catch (e) {
    warn(`好友申请通知发送失败：${e.message}（申请已记录，可用 qq-global__friend（action=list） 查看）`);
    return false;
  }
}

function onFriendRequestEvent(ev) {
  if (!onOff(conf().friendRequestEnabled, true)) return null;
  const flag = String(ev?.flag || '').trim();
  const uid = String(ev?.user_id ?? '').trim();
  const comment = String(ev?.comment || '').slice(0, 200);

  // 以磁盘为准做去重：热重载会短暂存在新旧两个模块实例，各有一份内存缓存；
  // 只看内存会把同一条申请各记一次、各通知一次。
  let disk = null;
  try { disk = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { /* 首次运行没有文件 */ }
  if (disk) state = { ...blankState(), ...disk, friendRequests: Array.isArray(disk.friendRequests) ? disk.friendRequests : [] };
  const s = loadState();
  s.friendRequests = Array.isArray(s.friendRequests) ? s.friendRequests : [];
  s.friendEvents = Array.isArray(s.friendEvents) ? s.friendEvents : [];
  s.friendEvents.push({ at: Date.now(), flag, uid, comment });
  if (s.friendEvents.length > 20) s.friendEvents = s.friendEvents.slice(-20);

  if (!flag) { saveState(); return null; }   // 没有 flag 的（多半是系统回声）点不了，但已留档
  // 只有「还在待处理」的同 flag 才拦：同一个人隔天重新申请，flag 往往不变，不能被旧记录挡死
  if (s.friendRequests.some((r) => r.flag === flag && r.status === 'pending')) { saveState(); return null; }
  // 同一个人、同样的验证文字：只有「已有一条还在待处理」时才当重复包拦住。
  // 已经被拒绝/通过后再发，说明是新的申请，必须重新生成待办（否则用户会觉得"拒了就再也看不到"）。
  if (uid && uid !== '0' && comment && s.friendRequests.some((r) => r.status === 'pending'
    && r.userId === uid && (r.comment || '') === comment)) {
    saveState();
    return null;
  }
  // 刚通过的同一个人、同一条留言：多半是协议端重放的旧申请，或对方连点。
  // 2 小时内不再重复报备（换留言/被拒绝后的重新申请不受影响）。
  if (comment && s.friendRequests.some((r) => r.status === 'approved' && r.flag === flag
    && (r.comment || '') === comment && Date.now() - Number(r.decidedAt || r.at) < 2 * 3600_000)) {
    const last = s.friendEvents[s.friendEvents.length - 1];
    if (last) last.ignored = 'approved_replay';
    saveState();
    return null;
  }
  const rec = {
    id: newReqId(),
    flag,
    userId: uid || '0',
    comment,
    at: Date.now(),
    status: 'pending'
  };
  s.friendRequests.push(rec);
  saveState();
  notifyFriendRequest(rec).catch(() => {});
  return rec;
}

async function friendListMap() {
  const list = await callAction('get_friend_list', {});
  const map = new Map();
  for (const f of Array.isArray(list) ? list : []) {
    if (f?.user_id) map.set(String(f.user_id), f);
  }
  return map;
}

async function decideFriend(id, approve) {
  const s = loadState();
  const rec = (s.friendRequests || []).find((r) => r.id === String(id) && r.status === 'pending');
  if (!rec) return { ok: false, error: `没有待处理的好友申请 #${id}` };
  // 通过前先记一份好友列表，通过后对比出新增的那个，把 QQ 号/昵称补回来
  const before = approve ? await friendListMap().catch(() => new Map()) : new Map();
  try {
    await callAction('set_friend_add_request', { flag: rec.flag, approve: !!approve });
  } catch (e1) {
    try {
      await callAction('set_doubt_friends_add_request', { flag: rec.flag, approve: !!approve });
    } catch (e2) {
      return { ok: false, error: `${e1.message} / ${e2.message}` };
    }
  }
  rec.status = approve ? 'approved' : 'rejected';
  rec.decidedAt = Date.now();
  if (approve) {
    await sleep(1500);
    const after = await friendListMap().catch(() => new Map());
    for (const [uid, f] of after) {
      if (!before.has(uid)) {
        rec.userId = uid;
        rec.nickname = String(f.nickname || f.remark || '');
        break;
      }
    }
  }
  saveState();
  return { ok: true, req: rec };
}

function parseFriendDecision(text) {
  const s = String(text || '').trim();
  // 「同意好友 #abcd」「同意 #abcd」「同意好友 abcd」都认
  const m = /(同意|通过|批准|拒绝|驳回)\s*(?:好友)?\s*[:：]?\s*#?\s*([a-z0-9]{4,8})/i.exec(s);
  if (m) return { approve: !/拒绝|驳回/.test(m[1]), id: m[2].toLowerCase() };
  // 只有一条待处理时，单独回「同意 / 拒绝」也生效（要求整句只有这一个词，避免误判闲聊）
  if (/^(同意|通过|批准|拒绝|驳回)[！!。.]?$/.test(s)) {
    const list = pendingFriendReqs();
    if (list.length === 1) return { approve: !/拒绝|驳回/.test(s), id: list[0].id };
  }
  return null;
}

async function connectRequestWs() {
  if (stopped) return;
  if (!onOff(conf().friendRequestEnabled, true)) return;
  if (reqWs) return;
  // 热重载时上一个模块实例的 socket 可能还没关干净：先掐掉，保证全局只有一条监听
  try {
    const prev = globalThis[WS_GLOBAL_KEY];
    if (prev && prev !== reqWs) prev.terminate?.();
  } catch { /* ignore */ }
  let WS = null;
  try {
    const mod = await import('ws');
    WS = mod.default || mod.WebSocket;
  } catch {
    warn('ws 模块不可用，好友申请监听未启动');
    return;
  }
  const c = getConfig()?.snowluma || {};
  const url = String(c.wsUrl || 'ws://127.0.0.1:3001');
  const token = String(c.accessToken || c.httpAccessToken || '');
  try {
    const socket = new WS(url, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
    reqWs = socket;
    globalThis[WS_GLOBAL_KEY] = socket;
    socket.on('open', () => log('好友申请监听已连接（独立 WS，只收 request 事件）'));
    socket.on('message', (raw) => {
      try {
        const ev = JSON.parse(String(raw));
        if (ev?.post_type === 'request' && ev?.request_type === 'friend') {
          const rec = onFriendRequestEvent(ev);
          if (rec) log(`收到好友申请 #${rec.id} QQ:${rec.userId}`);
        }
      } catch { /* 忽略非 JSON */ }
    });
    socket.on('close', () => {
      if (globalThis[WS_GLOBAL_KEY] === socket) globalThis[WS_GLOBAL_KEY] = null;
      if (reqWs === socket) reqWs = null;
      if (!stopped) scheduleReqWsReconnect();   // 主动停用时不要重连，否则热重载会泄漏一条条幽灵连接
    });
    socket.on('error', (e) => warn(`好友申请监听连接错误：${e.message}`));
  } catch (e) {
    warn(`好友申请监听启动失败：${e.message}`);
    scheduleReqWsReconnect();
  }
}

function scheduleReqWsReconnect() {
  if (stopped) return;
  if (reqWsRetry) return;
  reqWsRetry = setTimeout(() => {
    reqWsRetry = null;
    if (stopped) return;
    connectRequestWs().catch(() => {});
  }, 15_000);
  reqWsRetry.unref?.();
}

function closeRequestWs() {
  if (reqWsRetry) { clearTimeout(reqWsRetry); reqWsRetry = null; }
  const socket = reqWs;
  if (socket) {
    if (globalThis[WS_GLOBAL_KEY] === socket) globalThis[WS_GLOBAL_KEY] = null;
    try { socket.close(); } catch { /* ignore */ }
    reqWs = null;
  }
}

// ── 抽签与执行 ──────────────────────────────────────────────────────────

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function likeDelay() {
  const c = conf();
  const min = num(c.likeDelayMinMs, 1200, 200, 20_000);
  const max = Math.max(min, num(c.likeDelayMaxMs, 2600, min, 30_000));
  return min + Math.floor(Math.random() * (max - min + 1));
}

function matchFriend(f, needle) {
  const n = String(needle ?? '').trim();
  if (!n) return false;
  return String(f.user_id) === n
    || String(f.nickname ?? '').includes(n)
    || String(f.remark ?? '').includes(n);
}

/**
 * 解析这次要点赞的范围。优先级：
 *   1. 手动传了 friends（QQ号 / 备注 / 昵称）→ 只点这些，忽略设置里的范围；
 *   2. 否则按设置：全部 / 只点名单内 / 名单外都点。
 * 只读操作（get_login_info / get_friend_list），不会产生任何点赞。
 */
async function resolveTargets(opts = {}) {
  const c = conf();
  let selfId = '';
  try {
    const me = await callAction('get_login_info', {});
    selfId = String(me?.user_id ?? '');
  } catch { /* 拿不到就按原样处理 */ }

  let raw = await callAction('get_friend_list', {});
  raw = Array.isArray(raw)
    ? raw.filter((f) => f && f.user_id && String(f.user_id) !== selfId)
    : [];
  const allFriends = raw.length;

  const wants = splitList(opts.friends);
  let list = raw;
  let scope = 'all';
  let unmatched = [];

  if (wants.length) {
    list = raw.filter((f) => wants.some((w) => matchFriend(f, w)));
    unmatched = wants.filter((w) => !list.some((f) => matchFriend(f, w)));
    scope = 'custom';
  } else {
    const mode = String(c.likeScope || 'all').toLowerCase();
    const scopeList = splitList(c.likeList);
    if (mode === 'whitelist') {
      list = raw.filter((f) => scopeList.some((w) => matchFriend(f, w)));
      scope = 'whitelist';
    } else if (mode === 'blacklist') {
      list = raw.filter((f) => !scopeList.some((w) => matchFriend(f, w)));
      scope = 'blacklist';
    } else {
      scope = 'all';
    }
  }
  return { list, unmatched, scope, allFriends, selfId };
}

/**
 * 给好友点赞：名片赞（send_like） + 空间说说赞（get_qzone_msg_list → like_qzone）。
 *
 * 为什么逐个好友拉说说：协议端的「好友动态」列表（get_qzone_feeds）里没有 tid，
 * 而点赞接口要 tid；能拿到 tid 的只有按人查的说说列表，所以只能一个个来。
 * 代价是请求多，因此有 好友上限 / 每人几条 / 随机间隔 三道上限：
 *   · 每人之间随机停 1.2~2.6 秒，避免像脚本刷赞；
 *   · 名片赞按 QQ 号每天只做一次（本地记账）；
 *   · 空间赞按 tid 去重，60 天后才允许重新赞同一条。
 * 任何一个人失败都不影响其余人；连续失败 3 次就提前收手，防止把账号送进风控。
 */
async function runLikes(opts = {}) {
  const c = conf();
  const s = loadState();
  s.likes = s.likes && typeof s.likes === 'object' ? s.likes : {};
  if (!s.likes.likedTids || typeof s.likes.likedTids !== 'object') s.likes.likedTids = {};
  if (!s.likes.profileDay || typeof s.likes.profileDay !== 'object') s.likes.profileDay = {};
  if (!s.likes.qzoneDay || typeof s.likes.qzoneDay !== 'object') s.likes.qzoneDay = {};
  const likedTids = s.likes.likedTids;
  const profileDay = s.likes.profileDay;
  const qzoneDay = s.likes.qzoneDay;
  const today = dayKeyOf();
  const dry = onOff(c.dryRun, false);

  const result = {
    at: Date.now(),
    friends: 0,
    picked: 0,
    profileLikes: 0,
    profileSkipped: 0,
    qzoneLikes: 0,
    qzoneSkipped: 0,
    errors: []
  };
  const addErr = (msg) => { if (result.errors.length < 20) result.errors.push(clip(msg, 160)); };

  const explicitTarget = ['profile', 'qzone', 'both'].includes(String(opts.target || ''));
  const target = explicitTarget ? String(opts.target) : 'both';
  const wantProfile = explicitTarget ? target !== 'qzone' : onOff(c.likeProfile, true);
  const wantQzone = explicitTarget ? target !== 'profile' : onOff(c.likeQzone, true);

  const { list: targets, unmatched, scope, allFriends, selfId } = await resolveTargets(opts);
  result.selfId = selfId;
  result.scope = scope;
  result.allFriends = allFriends;
  result.friends = targets.length;
  result.unmatched = unmatched;
  if (!targets.length) {
    result.errors.push('没有匹配到要点赞的好友');
    s.likes.last = result;
    s.likes.lastAt = Date.now();
    saveState();
    return result;
  }

  const list = targets.slice();
  // 每天换个顺序，避免永远只照顾列表前几个人
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  const max = Math.min(list.length, num(opts.max ?? c.likeMaxFriends, 30, 1, 300));
  const picked = list.slice(0, max);
  result.picked = picked.length;

  let qzoneFail = 0;
  let profileFail = 0;

  for (const friend of picked) {
    const uid = String(friend.user_id);

    if (wantProfile) {
      if (profileDay[uid] === today) {
        result.profileSkipped += 1;
      } else if (profileFail < 3) {
        await sleep(likeDelay());
        try {
          if (!dry) {
            await callAction('send_like', { user_id: friend.user_id, times: num(c.likeProfileTimes, 10, 1, 20) });
          }
          result.profileLikes += 1;
          profileDay[uid] = today;
          profileFail = 0;
        } catch (e) {
          const msg = String(e.message || e);
          // 这两种不是故障，是"这个号点不了"：协议端解析不到 UID / 好友列表里混进了自己
          if (/禁止给自己点赞/.test(msg)) {
            result.profileSelfSkipped = (result.profileSelfSkipped || 0) + 1;
            profileDay[uid] = today;
          } else if (/resolve UID/i.test(msg)) {
            result.unresolved = (result.unresolved || 0) + 1;
            profileDay[uid] = today;   // 今天不再重试这个号，别一直撞同一个错误
          } else {
            profileFail += 1;
            addErr(`名片赞 ${uid}：${msg}`);
          }
        }
      }
    }

    if (wantQzone && qzoneFail < 3) {
      if (qzoneDay[uid] === today) {
        result.qzoneSkipped += 1;
      } else {
        try {
          const data = await callAction('get_qzone_msg_list', { target_uin: friend.user_id, pos: 0, num: 5 });
          const items = (Array.isArray(data?.msglist) ? data.msglist : [])
            .filter((m) => m && m.tid && !m.is_private);
          const per = num(opts.perFriend ?? c.likeQzonePerFriend, 1, 1, 5);
          // 只看最新 per 条；已赞过就跳过这个人，不往更早的翻 ——
          // 否则每天都会"补赞"更老的说说，几天就把人家历史全赞一遍。
          for (const m of items.slice(0, per)) {
            const tid = String(m.tid);
            if (likedTids[tid]) { result.qzoneSkipped += 1; continue; }
            await sleep(likeDelay());
            try {
              if (!dry) {
                await callAction('like_qzone', { tid, target_uin: friend.user_id, abstime: Number(m.time) || 0 });
              }
              likedTids[tid] = Date.now();
              result.qzoneLikes += 1;
            } catch (e) {
              addErr(`空间赞 ${uid}/${tid}：${e.message}`);
            }
          }
          qzoneDay[uid] = today;   // 这个人今天已经处理过，不再重复拉列表
        } catch (e) {
          const msg = String(e.message || e);
          // 对方把空间设成保密/仅好友可见之类，属于正常情况，不算失败
          if (/保密|没有权限|无权限|-10031|加密/.test(msg)) {
            result.qzonePrivate = (result.qzonePrivate || 0) + 1;
            qzoneDay[uid] = today;
          } else {
            qzoneFail += 1;
            addErr(`空间列表 ${uid}：${msg}`);
          }
        }
      }
    }
  }

  // 名片赞只留今天的记录；空间 tid 只留 60 天，别让状态文件无限长
  for (const k of Object.keys(profileDay)) if (profileDay[k] !== today) delete profileDay[k];
  for (const k of Object.keys(qzoneDay)) if (qzoneDay[k] !== today) delete qzoneDay[k];
  const cutoff = Date.now() - 60 * 86_400_000;
  for (const [tid, ts] of Object.entries(likedTids)) {
    if (Number(ts) < cutoff) delete likedTids[tid];
  }

  s.likes.last = result;
  s.likes.lastAt = Date.now();
  pushHistory('likes', result.errors.length === 0,
    `名片 ${result.profileLikes} / 空间 ${result.qzoneLikes} / 跳过 ${result.profileSkipped + result.qzoneSkipped} / 失败 ${result.errors.length}`);
  saveState();
  log(`点赞完成：好友 ${result.picked}/${result.friends}，名片 ${result.profileLikes}，空间 ${result.qzoneLikes}，失败 ${result.errors.length}`);
  return result;
}

function minuteInWindow(startRaw, endRaw) {
  const start = parseHM(startRaw, 9 * 60);
  let end = parseHM(endRaw, 23 * 60 + 30);
  if (end <= start) end = Math.min(23 * 60 + 59, start + 60);
  return start + Math.floor(Math.random() * (end - start + 1));
}

function makePlan(name, enabled, percent, startRaw, endRaw, now = new Date()) {
  if (!onOff(enabled, false)) return null;
  const p = num(percent, 10, 0, 100);
  const hit = Math.random() * 100 < p;
  if (!hit) return { hit: false, at: 0, done: false, tries: 0, error: '' };
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const at = dayStart + minuteInWindow(startRaw, endRaw) * 60_000;
  return { hit: true, at, done: false, tries: 0, error: '', name };
}

function planForDay(day, now = new Date()) {
  const c = conf();
  const plans = {};
  const start = c.activeStart || '09:00';
  const end = c.activeEnd || '23:30';
  const qzone = makePlan('qzone', c.qzoneEnabled, c.qzoneDailyPercent, start, end, now);
  if (qzone) plans.qzone = qzone;
  const avatar = makePlan('avatar', c.avatarEnabled, c.avatarDailyPercent, start, end, now);
  if (avatar) plans.avatar = avatar;
  const signature = makePlan('signature', c.signatureEnabled, c.signatureDailyPercent, start, end, now);
  if (signature) plans.signature = signature;
  const likes = makePlan('likes', c.likeEnabled, c.likeDailyPercent, start, end, now);
  if (likes) plans.likes = likes;
  const comment = makePlan('comment', c.commentEnabled, c.commentDailyPercent, start, end, now);
  if (comment) plans.comment = comment;
  return { day, plans };
}

function planSummary() {
  const s = loadState();
  const labels = { qzone: '发说说', avatar: '换头像', signature: '改签名', likes: '给好友点赞', comment: '评论好友说说' };
  const out = [];
  for (const [name, p] of Object.entries(s.plans || {})) {
    const label = labels[name] || name;
    if (!p.hit) out.push(`${label}：今天没抽中`);
    else if (p.done) out.push(`${label}：${clockOf(p.at)} 已执行${p.error ? `（${p.error}）` : ''}`);
    else out.push(`${label}：抽中 ${clockOf(p.at)}，还没到点`);
  }
  return out.join('；') || '今天没有启用的动作';
}

async function executePlan(name, plan) {
  const c = conf();
  const s = loadState();
  plan.tries = (plan.tries || 0) + 1;

  const dry = onOff(c.dryRun, false);
  try {
    if (name === 'qzone') {
      if (!s.drafts.length) {
        plan.done = true;
        plan.error = '草稿箱是空的';
        s.wantDraft = true;
        log('抽中发说说，但草稿箱是空的——跳过，并提醒主人可以攒稿');
        return;
      }
      const draft = s.drafts[0];
      if (dry) {
        log(`[演习] 本应发说说：${clip(draft.content, 60)}`);
        plan.done = true;
        plan.error = '演习模式';
        return;
      }
      const params = { content: draft.content, ugc_right: num(c.qzoneUgcRight, 1, 1, 128) };
      const images = Array.isArray(draft.images) ? draft.images.filter(Boolean) : [];
      if (images.length) params.images = images;
      await callAction('send_qzone_msg', params);
      s.drafts.shift();
      plan.done = true;
      pushHistory('qzone', true, clip(draft.content, 80));
      log(`已发说说（${clip(draft.content, 40)}）`);
      return;
    }

    if (name === 'avatar') {
      const library = libraryFiles().map((f) => ({ kind: 'lib', file: f.file, label: f.id }));
      const raw = splitList(c.avatarSources).map((v) => ({ kind: 'raw', value: v, label: v }));
      const sources = [...library, ...raw];
      if (!sources.length) {
        plan.done = true;
        plan.error = '头像池为空（聊天里存几张，或在设置里填链接）';
        return;
      }
      const pick = sources[(s.avatarIndex || 0) % sources.length];
      const src = pick.kind === 'lib' ? libraryRef(pick.file) : pick.value;
      const label = pick.label;
      if (dry) {
        log(`[演习] 本应换头像：${label}`);
        plan.done = true;
        plan.error = '演习模式';
        return;
      }
      await callAction('set_qq_avatar', { file: src });
      s.avatarIndex = ((s.avatarIndex || 0) + 1) % sources.length;
      plan.done = true;
      pushHistory('avatar', true, label);
      log(`已换头像（${pick.kind === 'lib' ? '头像库' : '链接池'}：${label}）`);
      return;
    }

    if (name === 'signature') {
      const texts = splitList(c.signatureTexts);
      if (!texts.length) {
        plan.done = true;
        plan.error = '签名池为空';
        return;
      }
      const text = texts[(s.signatureIndex || 0) % texts.length];
      if (dry) {
        log(`[演习] 本应改签名：${text}`);
        plan.done = true;
        plan.error = '演习模式';
        return;
      }
      await callAction('set_qq_profile', { personal_note: text });
      s.signatureIndex = ((s.signatureIndex || 0) + 1) % texts.length;
      plan.done = true;
      pushHistory('signature', true, text);
      log(`已改签名：${text}`);
    }

    if (name === 'likes') {
      const r = await runLikes();
      plan.done = true;
      const extra = [];
      if (r.qzonePrivate) extra.push(`私密空间 ${r.qzonePrivate}`);
      if (r.unresolved) extra.push(`无法解析 ${r.unresolved}`);
      if (r.profileSelfSkipped) extra.push(`跳过自己 ${r.profileSelfSkipped}`);
      plan.error = `名片 ${r.profileLikes} / 空间 ${r.qzoneLikes}`
        + (extra.length ? ` / ${extra.join('，')}` : '')
        + (r.errors.length ? ` / 失败 ${r.errors.length}` : '');
      return;
    }

    if (name === 'comment') {
      const r = await runComments({ dry });
      plan.done = true;
      plan.error = r.posted ? `评论 ${r.posted} 条` : (r.reason || '没评成');
      pushHistory('comment', r.posted > 0, plan.error);
      log(`自动评论：${plan.error}`);
      return;
    }
  } catch (e) {
    plan.error = String(e.message || e);
    pushHistory(name, false, plan.error);
    warn(`${name} 执行失败（第 ${plan.tries} 次）：${plan.error}`);
    if (plan.tries >= 3) plan.done = true;
    else plan.at = Date.now() + 20 * 60_000;   // 20 分钟后重试，最多 3 次
  } finally {
    // 成功分支里有 return，必须放 finally：否则"发成功但草稿没删/索引没存"，
    // 一重启就重发同一篇。
    saveState();
  }
}

let lastDoubtPoll = 0;

/** 兜底：定时拉「可疑好友申请」列表，补上事件漏掉的申请（5 分钟一次） */
async function pollDoubtRequests() {
  if (!onOff(conf().friendRequestEnabled, true)) return;
  if (Date.now() - lastDoubtPoll < 5 * 60_000) return;
  lastDoubtPoll = Date.now();
  let list;
  try {
    list = await callAction('get_doubt_friends_add_request', { count: 20 });
  } catch {
    return;
  }
  for (const it of Array.isArray(list) ? list : []) {
    const flag = String(it?.uid || '').trim();
    if (!flag) continue;
    const s = loadState();
    s.friendRequests = Array.isArray(s.friendRequests) ? s.friendRequests : [];
    if (s.friendRequests.some((r) => r.flag === flag && r.status === 'pending')) continue;
    const rec = {
      id: newReqId(),
      flag,
      userId: String(it.user_id || '0'),
      comment: String(it.msg || it.reason || '').slice(0, 200),
      at: Date.now(),
      status: 'pending',
      source: 'doubt'
    };
    s.friendRequests.push(rec);
    saveState();
    notifyFriendRequest(rec).catch(() => {});
    log(`发现待处理好友申请 #${rec.id}（可疑列表）`);
  }
}

/**
 * 补登记：插件重载/短暂掉线时，事件可能已经进了 friendEvents 却没生成待办。
 * 启动时把最近 2 小时内、还没处理过的原始事件补成待办并发通知（同一 flag 只补一次）。
 */
function backfillRecentFriendEvents() {
  if (!onOff(conf().friendRequestEnabled, true)) return;
  const s = loadState();
  const now = Date.now();
  const fresh = (s.friendEvents || []).filter((e) => !e.backfilled && now - Number(e.at) < 2 * 3600_000);
  if (!fresh.length) return;
  for (const e of fresh) e.backfilled = true;
  saveState();
  const seen = new Set();
  for (const e of fresh.slice().reverse()) {
    if (!e.flag || seen.has(e.flag)) continue;
    seen.add(e.flag);
    const rec = onFriendRequestEvent({ flag: e.flag, user_id: e.uid, comment: e.comment });
    if (rec) log(`补登记好友申请 #${rec.id}（事件时间 ${new Date(Number(e.at)).toLocaleTimeString()}）`);
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const s = loadState();
    const today = dayKeyOf();
    if (s.day !== today) {
      const fresh = planForDay(today);
      s.day = fresh.day;
      s.plans = fresh.plans;
      saveState();
      log(`新的一天：${planSummary()}`);
      return;
    }

    // 插件升级后新增的动作（例如点赞）当天还没有签：补一次，已有的签不动。
    // 不补的话，新功能要等到第二天零点才会第一次抽签，看起来像"装了没反应"。
    const fresh = planForDay(today);
    let added = false;
    for (const [name, plan] of Object.entries(fresh.plans)) {
      if (!s.plans[name]) { s.plans[name] = plan; added = true; }
    }
    if (added) {
      saveState();
      log(`补上新动作的抽签：${planSummary()}`);
    }

    const now = Date.now();
    for (const [name, plan] of Object.entries(s.plans || {})) {
      if (!plan?.hit || plan.done) continue;
      if (Number(plan.at) > now) continue;
      await executePlan(name, plan);
    }
    await pollDoubtRequests();
    saveState();
  } catch (e) {
    warn(`生活调度失败：${e.message}`);
  } finally {
    busy = false;
  }
}

// ── 生命周期 ────────────────────────────────────────────────────────────

// ── 工具整合：19 个内部工具 → 4 个分组入口 ────────────────────────────────
//
// 技能页会把每个工具 id 渲染成一个标签，19 个太长。这里保留内部实现不变，
// 只在注册层收口成 qzone / avatar / like / friend 四个入口，用 action 选动作。

function registerGroupedTools(register, defs) {
  const byId = new Map(defs.map((d) => [d.id, d]));

  const group = (id, name, icon, description, mapping) => {
    const actions = {};
    for (const [action, srcId] of Object.entries(mapping)) {
      const def = byId.get(srcId);
      if (def) actions[action] = def;
    }
    if (!Object.keys(actions).length) return;
    const props = {
      action: {
        type: 'string',
        enum: Object.keys(actions),
        description: '要执行的动作，见工具描述。'
      }
    };
    for (const def of Object.values(actions)) {
      for (const [k, v] of Object.entries(def.parameters?.properties || {})) {
        if (k !== 'action' && !props[k]) props[k] = v;
      }
    }
    register({
      id,
      name,
      category: 'system',
      icon,
      description,
      parameters: { type: 'object', properties: props, required: ['action'] },
      async execute(ctx, args) {
        const action = String(args?.action || '').trim();
        const def = actions[action];
        if (!def) return { content: `错误：action 只能是 ${Object.keys(actions).join('、')}。`, isError: true };
        const { action: _ignored, ...rest } = args || {};
        return def.execute(ctx, rest);
      }
    });
  };

  group('qzone', 'QQ空间', '🌌',
    'QQ空间统一入口，用 action 选动作：'
    + 'draft（攒草稿，content/images）；drafts（看草稿）；post（发一条说说）；drop（删草稿，id）；'
    + 'plan（看今天的发表计划）；posts（看好友最近说说，target_uin/limit）；'
    + 'comment（评论好友说说，target_uin/content，可带 tid 或 index）；'
    + 'comment_settings（看自动评论设置）；comment_log（看自动评论记录）。',
    {
      draft: 'draft', drafts: 'drafts', post: 'post_now', drop: 'drop', plan: 'plan',
      posts: 'qzone_posts', comment: 'qzone_comment',
      comment_settings: 'qzone_comment_preview', comment_log: 'qzone_comment_status'
    });

  group('avatar', '头像', '🖼️',
    '头像统一入口，用 action 选动作：'
    + 'save（把聊天图片存进头像库，messageId/index）；library（看头像库）；'
    + 'use（从库里选一张换上，id）；from_msg（直接用聊天图片换头像，messageId/index）。',
    { save: 'avatar_save', library: 'avatar_library', use: 'avatar_use', from_msg: 'avatar_from_msg' });

  group('like', '点赞', '👍',
    '点赞统一入口，用 action 选动作：'
    + 'all（给好友点赞，可带 target/friends/max/perFriend）；preview（看点赞范围）；status（看点赞记录）。',
    { all: 'like_all', preview: 'like_preview', status: 'like_status' });

  group('friend', '好友申请', '👥',
    '好友申请统一入口（仅主人私聊可用），用 action 选动作：'
    + 'list（看待处理申请）；approve（同意，id）；reject（拒绝，id）。',
    { list: 'friend_requests', approve: 'friend_approve', reject: 'friend_reject' });
}

export function setup(host) {
  api = host;
  log = host?.log || (() => {});
  warn = host?.warn || log;
  ensureDir();
  ensureAvatarDir();
  loadState();

  // 先收集内部工具，最后再注册成 4 个分组入口
  const collected = [];
  const realRegister = host.registerTool.bind(host);
  host.registerTool = (def) => { collected.push(def); };

  host.registerTool({
    id: 'draft',
    name: '攒一条说说草稿',
    description:
      '把一条想发到 QQ 空间的说说存进草稿箱（只在和主人或管理员的私聊里可用）。'
      + '存进去不等于马上发：插件每天抽签，抽中了才会在当天的随机时间发最早那篇。'
      + 'content 是说说正文（第一人称、像平时说话，别写“今天发了条说说”这种元叙述）；'
      + 'images 可选，多个用换行或逗号分隔，支持 http(s)://、file://、base64://。',
    category: 'system',
    icon: '📝',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '说说正文。' },
        images: { type: 'string', description: '可选，图片地址，多个用换行分。' }
      },
      required: ['content']
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：草稿箱只能在和主人或管理员的私聊里用。', isError: true };
      const s = loadState();
      const max = num(conf().maxDrafts, 20, 1, 100);
      if (s.drafts.length >= max) {
        return { content: `错误：草稿箱满了（上限 ${max} 篇）。先用 qq-global__qzone（action=drafts） 看看，删掉旧的再存。`, isError: true };
      }
      const content = String(args?.content ?? '').trim();
      if (content.length < 2) return { content: '错误：说说正文太短了。', isError: true };
      if (content.length > 1000) return { content: '错误：说说正文超过 1000 字，拆短一点。', isError: true };
      const images = splitList(args?.images);
      const id = `d${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
      s.drafts.push({ id, content: clip(content, 1000), images, createdAt: Date.now() });
      saveState();
      return {
        content: `已存进草稿箱（第 ${s.drafts.length} 篇）。发不发、什么时候发由每日抽签决定，不要对主人承诺具体时间。`,
        isError: false
      };
    }
  });

  host.registerTool({
    id: 'drafts',
    name: '看草稿箱',
    description: '列出草稿箱里待发的说说（只在主人私聊可用），带编号、时间和前 60 字。',
    category: 'system',
    icon: '📋',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(ctx) {
      if (!canUseTools(ctx)) return { content: '错误：草稿箱只能在和主人或管理员的私聊里看。', isError: true };
      const s = loadState();
      if (!s.drafts.length) return { content: '草稿箱是空的。想攒就现在写一条。', isError: false };
      const lines = s.drafts.map((d, i) => `${i + 1}. [${d.id}] ${new Date(d.createdAt).toLocaleString('zh-CN', { hour12: false })}｜${clip(d.content, 60)}${d.images?.length ? `（${d.images.length} 张图）` : ''}`);
      return { content: `待发 ${s.drafts.length} 篇：\n${lines.join('\n')}`, isError: false };
    }
  });

  host.registerTool({
    id: 'post_now',
    name: '现在就发一篇',
    description:
      '不等抽签，立刻把草稿箱里的一篇发到 QQ 空间（只在主人私聊可用）。'
      + '传 id 指定某篇；不传就发最早那篇。发表成功后会从草稿箱移除。',
    category: 'system',
    icon: '🚀',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '可选，草稿编号；不填=最早那篇。' } },
      required: []
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：发表说说只能在和主人或管理员的私聊里操作。', isError: true };
      const s = loadState();
      if (!s.drafts.length) return { content: '错误：草稿箱是空的，先攒一条。', isError: true };
      let idx = 0;
      const want = String(args?.id ?? '').trim();
      if (want) {
        idx = s.drafts.findIndex((d) => d.id === want);
        if (idx < 0) return { content: `错误：草稿箱里没有编号 ${want}。`, isError: true };
      }
      const draft = s.drafts[idx];
      if (onOff(conf().dryRun, false)) {
        return { content: `演习模式：没有真的发。本来会发：${clip(draft.content, 80)}`, isError: false };
      }
      try {
        const c = conf();
        const params = { content: draft.content, ugc_right: num(c.qzoneUgcRight, 1, 1, 128) };
        if (draft.images?.length) params.images = draft.images;
        await callAction('send_qzone_msg', params);
        s.drafts.splice(idx, 1);
        saveState();
        pushHistory('qzone', true, `手动发布：${clip(draft.content, 60)}`);
        return { content: '已发到 QQ 空间。不要在群里复述这件事，也不必主动邀功。', isError: false };
      } catch (e) {
        return { content: `错误：发表失败：${e.message}`, isError: true };
      }
    }
  });

  host.registerTool({
    id: 'drop',
    name: '删草稿',
    description: '从草稿箱删掉一篇（只在主人私聊可用），传编号 id。',
    category: 'system',
    icon: '🗑️',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '草稿编号（来自 qq-global__qzone（action=drafts））。' } },
      required: ['id']
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：草稿箱只能在和主人或管理员的私聊里操作。', isError: true };
      const s = loadState();
      const id = String(args?.id ?? '').trim();
      const idx = s.drafts.findIndex((d) => d.id === id);
      if (idx < 0) return { content: `错误：没有编号 ${id} 的草稿。`, isError: true };
      s.drafts.splice(idx, 1);
      saveState();
      return { content: `已删掉草稿 ${id}，剩 ${s.drafts.length} 篇。`, isError: false };
    }
  });

  host.registerTool({
    id: 'like_all',
    name: '给好友点赞',
    description:
      '立刻给好友们点赞：名片赞 + 空间最新说说赞（只在主人私聊可用）。'
      + '按设置里的好友上限、每人几条、随机间隔执行，人多时可能要几分钟；同名/已赞过的会跳过。'
      + '主人说“去给好友点个赞 / 帮我点一圈”时用它。',
    category: 'system',
    icon: '👍',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['both', 'profile', 'qzone'], description: '点哪里：both=名片+空间（默认），profile=只点名片，qzone=只点空间。' },
        friends: { type: 'string', description: '可选，只点这些人：QQ号 / 备注 / 昵称，多个用逗号或换行分隔；不填=按设置里的范围。' },
        max: { type: 'integer', description: '可选，这次最多点几个好友，1~300；不填用设置。' },
        perFriend: { type: 'integer', description: '可选，每人最多点几条说说，1~5；不填用设置。' }
      },
      required: []
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：点赞只能在和主人或管理员的私聊里操作。', isError: true };
      try {
        const r = await runLikes(args || {});
        const dry = onOff(conf().dryRun, false);
        const lines = [
          `${dry ? '（演习模式，没有真的调用接口）' : ''}好友 ${r.picked}/${r.friends} 人：`
          + `名片赞 ${r.profileLikes}，空间赞 ${r.qzoneLikes}，跳过 ${r.profileSkipped + r.qzoneSkipped}，失败 ${r.errors.length}`
        ];
        const notes = [];
        if (r.qzonePrivate) notes.push(`对方空间设了保密 ${r.qzonePrivate} 个（正常，不算失败）`);
        if (r.unresolved) notes.push(`协议端解析不到 UID ${r.unresolved} 个`);
        if (r.profileSelfSkipped) notes.push('好友列表里混进了自己，已跳过');
        if (notes.length) lines.push(notes.join('；'));
        const scopeText = r.scope === 'custom' ? '指定名单'
          : r.scope === 'whitelist' ? '设置里的白名单'
            : r.scope === 'blacklist' ? '全部好友（排除名单）' : '全部好友';
        lines.push(`范围：${scopeText}，匹配 ${r.friends} 人`);
        if (r.unmatched?.length) lines.push(`没匹配到：${r.unmatched.join('、')}`);
        if (r.errors.length) {
          lines.push('前几条失败：\n' + r.errors.slice(0, 5).map((e) => `- ${e}`).join('\n'));
        }
        lines.push('这件事不用在群里说，也不用向主人复述细节。');
        return { content: lines.join('\n'), isError: false };
      } catch (e) {
        return { content: `错误：点赞失败：${e.message}`, isError: true };
      }
    }
  });

  host.registerTool({
    id: 'like_preview',
    name: '预览点赞范围',
    description:
      '只算这次会给谁点赞，不点任何赞、不改任何东西（只在主人私聊可用）。'
      + '参数和 like_all 一样：target=both/profile/qzone，friends 填 QQ号/备注/昵称，max 限人数。'
      + '主人不确定范围会不会点错人时，先用它看一眼再执行。',
    category: 'system',
    icon: '👀',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['both', 'profile', 'qzone'], description: '可选，看哪一类：both/profile/qzone。' },
        friends: { type: 'string', description: '可选，QQ号 / 备注 / 昵称，多个用逗号或换行分隔。' },
        max: { type: 'integer', description: '可选，最多算几个人，1~300。' }
      },
      required: []
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：预览只能在和主人或管理员的私聊里用。', isError: true };
      try {
        const r = await resolveTargets(args || {});
        const max = Math.min(r.list.length, num(args?.max ?? conf().likeMaxFriends, 30, 1, 300));
        const picked = r.list.slice(0, max);
        const names = picked.slice(0, 40).map((f) => `${f.remark || f.nickname || f.user_id}(${f.user_id})`);
        const scopeText = r.scope === 'custom' ? '指定名单'
          : r.scope === 'whitelist' ? '设置里的白名单'
            : r.scope === 'blacklist' ? '全部好友（排除名单）' : '全部好友';
        const lines = [
          `范围：${scopeText}`,
          `匹配 ${r.list.length} 人，这次最多点 ${picked.length} 人：`,
          names.join('、') || '（空）'
        ];
        if (r.unmatched.length) lines.push(`没匹配到：${r.unmatched.join('、')}`);
        lines.push('这只是预览，没有点任何赞。');
        return { content: lines.join('\n'), isError: false };
      } catch (e) {
        return { content: `错误：预览失败：${e.message}`, isError: true };
      }
    }
  });

  host.registerTool({
    id: 'like_status',
    name: '看点赞记录',
    description: '看最近一次给好友点赞的结果、今天已经赞过多少人、空间去重了多少条（只在主人私聊可用）。',
    category: 'system',
    icon: '📊',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(ctx) {
      if (!canUseTools(ctx)) return { content: '错误：点赞记录只能在和主人或管理员的私聊里看。', isError: true };
      const s = loadState();
      const likes = s.likes || {};
      const last = likes.last;
      if (!last) return { content: '还没有执行过点赞。', isError: false };
      const lines = [
        `最近一次：${new Date(last.at).toLocaleString('zh-CN', { hour12: false })}`,
        `好友 ${last.picked}/${last.friends} 人｜名片赞 ${last.profileLikes}｜空间赞 ${last.qzoneLikes}｜跳过 ${last.profileSkipped + last.qzoneSkipped}｜失败 ${last.errors.length}`,
        `本地去重：空间 ${Object.keys(likes.likedTids || {}).length} 条，今天名片 ${Object.keys(likes.profileDay || {}).length} 人`
      ];
      if (last.errors?.length) lines.push('失败样例：\n' + last.errors.slice(0, 5).map((e) => `- ${e}`).join('\n'));
      const c = conf();
      const mode = String(c.likeScope || 'all').toLowerCase();
      const scopeText = mode === 'whitelist' ? '只点名单内' : mode === 'blacklist' ? '名单外都点' : '全部好友';
      lines.push(`当前设置：${scopeText}；名单：${String(c.likeList || '（空）').replace(/[\r\n]+/g, '、')}`);
      return { content: lines.join('\n'), isError: false };
    }
  });

  host.registerTool({
    id: 'avatar_save',
    name: '从聊天存头像',
    description:
      '把当前会话某条消息里的图片存进「头像库」（只在主人/管理员私聊可用）。'
      + 'messageId 填聊天记录行首的 #数字；一条消息多张图时 index 从 0 开始。'
      + '存完可以再用 avatar_use 挑一张换上，或者 avatar_from_msg 一步到位。',
    category: 'system',
    icon: '🖼️',
    parameters: {
      type: 'object',
      properties: {
        messageId: { type: ['integer', 'string'], description: '消息 id（聊天记录里每条消息前的 #数字）。' },
        index: { type: 'integer', description: '可选，一条消息里有多张图时选第几张，从 0 开始，默认 0。' }
      },
      required: ['messageId']
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：头像库只能在和主人或管理员的私聊里用。', isError: true };
      try {
        const row = ctx.store?.findByMid?.(ctx.chatKey, args?.messageId);
        if (!row) return { content: '错误：当前会话里找不到这条消息，确认 id 是聊天记录行首的 #数字。', isError: true };
        const ref = pickImageFromRow(row, args?.index);
        if (!ref) return { content: '错误：这条消息里没有可用的图片。', isError: true };
        const saved = await saveImageToLibrary(ref);
        return { content: `已存入头像库：${saved.id}（${Math.round(saved.size / 1024)}KB）。要换上就用 avatar_use，id 填这个文件名。`, isError: false };
      } catch (e) {
        return { content: `错误：保存失败：${e.message}`, isError: true };
      }
    }
  });

  host.registerTool({
    id: 'avatar_library',
    name: '看头像库',
    description: '列出头像库里保存的图片（主人/管理员私聊可用），带文件名、大小和时间。',
    category: 'system',
    icon: '📚',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(ctx) {
      if (!canUseTools(ctx)) return { content: '错误：头像库只能在和主人或管理员的私聊里看。', isError: true };
      const list = libraryFiles();
      if (!list.length) return { content: '头像库还是空的。可以在聊天里发张图，然后让我「存进头像库」。', isError: false };
      const lines = list.slice(0, 30).map((f, i) => `${i + 1}. ${f.id}｜${Math.round(f.size / 1024)}KB｜${new Date(f.mtime).toLocaleString('zh-CN', { hour12: false })}`);
      return { content: `头像库共 ${list.length} 张：\n${lines.join('\n')}\n\n用 avatar_use 并把 id 填成文件名即可换上。`, isError: false };
    }
  });

  host.registerTool({
    id: 'avatar_use',
    name: '选库里的头像',
    description: '从头像库挑一张换成 QQ 头像（主人/管理员私聊可用）。id 用 avatar_library 列出的文件名。',
    category: 'system',
    icon: '🎭',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '头像库里的文件名，例如 av-1792650000000-123.jpg。' } },
      required: ['id']
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：换头像只能在和主人或管理员的私聊里操作。', isError: true };
      const item = findLibraryItem(args?.id);
      if (!item) return { content: `错误：头像库里没有 ${String(args?.id ?? '')}，先用 avatar_library 看看有哪些。`, isError: true };
      if (onOff(conf().dryRun, false)) return { content: `演习模式：没有真的换。本来会用 ${item.id}。`, isError: false };
      try {
        await callAction('set_qq_avatar', { file: libraryRef(item.file) });
        pushHistory('avatar', true, `头像库：${item.id}`);
        saveState();
        return { content: `已把头像换成库里的 ${item.id}。`, isError: false };
      } catch (e) {
        return { content: `错误：换头像失败：${e.message}`, isError: true };
      }
    }
  });

  host.registerTool({
    id: 'avatar_from_msg',
    name: '用聊天图片换头像',
    description:
      '直接从当前会话某条消息的图片换 QQ 头像，一步到位（主人/管理员私聊可用）。'
      + 'messageId 填聊天记录行首的 #数字；会同时存进头像库，方便以后再用。',
    category: 'system',
    icon: '⚡',
    parameters: {
      type: 'object',
      properties: {
        messageId: { type: ['integer', 'string'], description: '消息 id（聊天记录里的 #数字）。' },
        index: { type: 'integer', description: '可选，多张图时选第几张，从 0 开始。' }
      },
      required: ['messageId']
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：换头像只能在和主人或管理员的私聊里操作。', isError: true };
      try {
        const row = ctx.store?.findByMid?.(ctx.chatKey, args?.messageId);
        if (!row) return { content: '错误：当前会话里找不到这条消息。', isError: true };
        const ref = pickImageFromRow(row, args?.index);
        if (!ref) return { content: '错误：这条消息里没有可用的图片。', isError: true };
        const saved = await saveImageToLibrary(ref);
        if (onOff(conf().dryRun, false)) {
          return { content: `演习模式：已存进头像库 ${saved.id}，但没有真的换。`, isError: false };
        }
        await callAction('set_qq_avatar', { file: libraryRef(saved.file) });
        pushHistory('avatar', true, `聊天图片：${saved.id}`);
        saveState();
        return { content: `已用这张图换好头像，同时存进了头像库（${saved.id}）。`, isError: false };
      } catch (e) {
        return { content: `错误：换头像失败：${e.message}`, isError: true };
      }
    }
  });

  host.registerTool({
    id: 'qzone_posts',
    name: '看好友说说',
    description: '列出某个好友最近的 QQ 空间说说（带序号、时间、评论数），挑一条再评论。只在主人或管理员私聊可用。',
    category: 'system',
    icon: '📝',
    parameters: {
      type: 'object',
      properties: {
        target_uin: { type: 'string', description: '好友 QQ 号。' },
        limit: { type: 'number', description: '看几条，默认 5，最多 20。' }
      },
      required: ['target_uin']
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：说说只能在和主人或管理员的私聊里看。', isError: true };
      const uin = String(args?.target_uin ?? '').trim();
      if (!/^\d{5,15}$/.test(uin)) return { content: '错误：好友 QQ 号不对。', isError: true };
      const limit = num(args?.limit, 5, 1, 20);
      let list;
      try {
        list = await qzonePostsOf(uin, limit);
      } catch (e) {
        return { content: `错误：拉取说说失败：${e.message}`, isError: true };
      }
      if (!list.length) return { content: `QQ ${uin} 最近没有可见的说说（或不是好友、空间有权限限制）。`, isError: false };
      const lines = list.map((m, i) => {
        const text = clip(String(m?.content || '（无正文）').replace(/\s+/g, ' '), 40);
        return `${i + 1}. ${fmtQzoneTime(m?.time)}｜评论 ${m?.comment_num ?? 0}｜${text}`;
      });
      return {
        content: `QQ ${uin} 最近 ${list.length} 条说说：\n${lines.join('\n')}\n要评论第几条，用 qq-global__qzone（action=comment），index 填序号（默认第 1 条）。`,
        isError: false
      };
    }
  });

  host.registerTool({
    id: 'qzone_comment',
    name: '评论好友说说',
    description: '给好友的某条 QQ 空间说说写评论。可以指定 tid，也可以只给 index（默认第 1 条最新说说）。只在主人或管理员私聊可用。',
    category: 'system',
    icon: '💬',
    parameters: {
      type: 'object',
      properties: {
        target_uin: { type: 'string', description: '说说所属好友的 QQ 号。' },
        content: { type: 'string', description: '评论正文，1~200 字。' },
        tid: { type: 'string', description: '可选，说说 tid；不填就按 index 从最近说说里挑。' },
        index: { type: 'number', description: '可选，评论最近第几条，默认 1。' }
      },
      required: ['target_uin', 'content']
    },
    async execute(ctx, args) {
      if (!canUseTools(ctx)) return { content: '错误：评论只能在和主人或管理员的私聊里发。', isError: true };
      const uin = String(args?.target_uin ?? '').trim();
      if (!/^\d{5,15}$/.test(uin)) return { content: '错误：好友 QQ 号不对。', isError: true };
      const content = String(args?.content ?? '').trim();
      if (content.length < 1) return { content: '错误：评论不能为空。', isError: true };
      if (content.length > 200) return { content: '错误：评论太长（最多 200 字）。', isError: true };

      let tid = String(args?.tid ?? '').trim();
      let targetText = '';
      if (!tid) {
        const index = num(args?.index, 1, 1, 20);
        let list;
        try {
          list = await qzonePostsOf(uin, Math.max(index, 10));
        } catch (e) {
          return { content: `错误：拉取说说失败：${e.message}`, isError: true };
        }
        const post = list[index - 1];
        if (!post?.tid) return { content: `错误：QQ ${uin} 没有第 ${index} 条说说可评论。`, isError: true };
        tid = String(post.tid);
        targetText = clip(String(post.content || '').replace(/\s+/g, ' '), 30);
      }
      try {
        await callAction('comment_qzone', { tid, content, target_uin: Number(uin) });
      } catch (e) {
        return { content: `错误：评论失败：${e.message}`, isError: true };
      }
      return {
        content: `已评论 QQ ${uin} 的说说${targetText ? `「${targetText}」` : ''}：${content}`,
        isError: false
      };
    }
  });

  host.registerTool({
    id: 'qzone_comment_preview',
    name: '看评论设置',
    description: '查看 QQ 空间自动评论的开关、今天的评论次数/上限、范围、文案池和间隔。只在主人或管理员私聊可用。',
    category: 'system',
    icon: '⚙️',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(ctx) {
      if (!canUseTools(ctx)) return { content: '错误：评论设置只能在和主人或管理员的私聊里看。', isError: true };
      const c = conf();
      const used = todayComments().length;
      const quota = num(c.commentDailyLimit, 3, 1, 50);
      const t = llmTarget();
      const scope = String(c.commentScope || 'all') === 'all' ? '全部好友' : `指定 ${splitList(c.commentList).length} 人`;
      return {
        content: [
          `自动评论：${onOff(c.commentEnabled, false) ? '开' : '关'}（每天抽中概率 ${num(c.commentDailyPercent, 50, 0, 100)}%）`,
          `评论次数：今天已评 ${used} 条 / 上限 ${quota} 条${used >= quota ? '（已用完）' : `（还能评 ${quota - used} 条）`}`,
          `每个好友最多 ${num(c.commentPerFriend, 1, 1, 5)} 条`,
          `范围：${scope}`,
          `评论方式：看说说正文后由模型现写一句${t ? `（模型 ${t.model}）` : '（模型未配置，自动评论会跳过）'}`,
          `间隔：${num(c.commentDelayMinMs, 3000, 500, 60000)}~${num(c.commentDelayMaxMs, 8000, 500, 120000)} 毫秒`,
          '手动评论用 qq-global__qzone（action=comment）（不受每天次数限制）。'
        ].join('\n'),
        isError: false
      };
    }
  });

  host.registerTool({
    id: 'qzone_comment_status',
    name: '看评论记录',
    description: '查看机器人最近自动发过的 QQ 空间评论（时间、对象、内容）。只在主人或管理员私聊可用。',
    category: 'system',
    icon: '🧾',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(ctx) {
      if (!canUseTools(ctx)) return { content: '错误：评论记录只能在和主人或管理员的私聊里看。', isError: true };
      const list = (loadState().comments || []).slice(-10).reverse();
      if (!list.length) return { content: '还没有自动评论记录。', isError: false };
      const lines = list.map((x) => `${fmtQzoneTime(Math.floor(Number(x.at) / 1000))}｜QQ:${x.uin}｜${clip(x.content, 30)}`);
      return { content: `最近 ${list.length} 条自动评论：\n${lines.join('\n')}`, isError: false };
    }
  });

  host.registerTool({
    id: 'friend_requests',
    name: '看好友申请',
    description: '主人查看待处理的好友申请（只在主人私聊可用），带编号、QQ 和验证留言。',
    category: 'system',
    icon: '👥',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(ctx) {
      if (!(ctx?.kind === 'private' && isOwnerChat(ctx.chatId))) {
        return { content: '错误：只有主人可以查看好友申请。', isError: true };
      }
      const list = pendingFriendReqs();
      if (!list.length) return { content: '现在没有待处理的好友申请。', isError: false };
      const lines = list.map((r) => {
        const who = r.userId && r.userId !== '0'
          ? `QQ:${r.userId}${r.nickname ? ` ${r.nickname}` : ''}`
          : `UID:${r.flag}`;
        return `#${r.id}｜${who}｜${r.comment || '（没写验证）'}`;
      });
      return { content: `待处理 ${list.length} 条：\n${lines.join('\n')}\n回复「同意好友 #编号」或「拒绝好友 #编号」。`, isError: false };
    }
  });

  host.registerTool({
    id: 'friend_approve',
    name: '同意好友申请',
    description: '主人同意一条好友申请（只在主人私聊可用）。也可以在私聊里直接回「同意好友 #编号」。',
    category: 'system',
    icon: '✅',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '申请编号。' } },
      required: ['id']
    },
    async execute(ctx, args) {
      if (!(ctx?.kind === 'private' && isOwnerChat(ctx.chatId))) {
        return { content: '错误：只有主人可以同意好友申请。', isError: true };
      }
      const r = await decideFriend(String(args?.id ?? '').trim(), true);
      if (!r.ok) return { content: `错误：${r.error}`, isError: true };
      return { content: `已同意 #${r.req.id}（QQ:${r.req.userId}）的好友申请。`, isError: false };
    }
  });

  host.registerTool({
    id: 'friend_reject',
    name: '拒绝好友申请',
    description: '主人拒绝一条好友申请（只在主人私聊可用）。也可以在私聊里直接回「拒绝好友 #编号」。',
    category: 'system',
    icon: '⛔',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '申请编号。' } },
      required: ['id']
    },
    async execute(ctx, args) {
      if (!(ctx?.kind === 'private' && isOwnerChat(ctx.chatId))) {
        return { content: '错误：只有主人可以拒绝好友申请。', isError: true };
      }
      const r = await decideFriend(String(args?.id ?? '').trim(), false);
      if (!r.ok) return { content: `错误：${r.error}`, isError: true };
      return { content: `已拒绝 #${r.req.id}（QQ:${r.req.userId}）的好友申请。`, isError: false };
    }
  });

  host.registerTool({
    id: 'plan',
    name: '看今天的发表计划',
    description: '看今天三个动作（说说/头像/签名）各有没有抽中、抽中几点、是否已执行，以及草稿箱数量（只在主人私聊可用）。',
    category: 'system',
    icon: '🎲',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(ctx) {
      if (!canUseTools(ctx)) return { content: '错误：发表计划只能在和主人或管理员的私聊里看。', isError: true };
      const s = loadState();
      const c = conf();
      const lines = [
        `今天：${planSummary()}`,
        `草稿箱：${s.drafts.length} 篇`,
        `模式：${onOff(c.dryRun, false) ? '演习（只记录不真发）' : '真实执行'}`,
        '概率：说说 ' + num(c.qzoneDailyPercent, 25, 0, 100) + '%，头像 '
          + num(c.avatarDailyPercent, 8, 0, 100) + '%，签名 ' + num(c.signatureDailyPercent, 5, 0, 100) + '%（每天独立抽）',
        '这些只是计划，不要向主人保证具体会不会发。'
      ];
      return { content: lines.join('\n'), isError: false };
    }
  });

  log(`QQ 生活已加载：说说 ${onOff(conf().qzoneEnabled, true) ? `${num(conf().qzoneDailyPercent, 25, 0, 100)}%/天` : '关'}，`
    + `头像 ${onOff(conf().avatarEnabled, false) ? `${num(conf().avatarDailyPercent, 8, 0, 100)}%/天` : '关'}，`
    + `签名 ${onOff(conf().signatureEnabled, false) ? `${num(conf().signatureDailyPercent, 5, 0, 100)}%/天` : '关'}，`
    + `点赞 ${onOff(conf().likeEnabled, true) ? `${num(conf().likeDailyPercent, 100, 0, 100)}%/天（好友上限 ${num(conf().likeMaxFriends, 30, 1, 300)}）` : '关'}`
    + `${onOff(conf().dryRun, false) ? '（演习模式）' : ''}`);

  host.registerTool = realRegister;
  registerGroupedTools(realRegister, collected);
}

export function available() {
  return { ok: true };
}

export function activate() {
  stopped = false;
  ensureDir();
  ensureAvatarDir();
  loadState();
  if (timer) clearInterval(timer);
  timer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  timer.unref?.();
  // 立刻排一次今天的签：避免"刚装好就关掉"导致状态文件一直是空的
  tick().catch(() => {});
  // 好友申请旁路：独立 WS，只收 request 事件
  connectRequestWs().catch(() => {});
  // 补登记：重载期间只落了 friendEvents、没生成待办的申请
  try { backfillRecentFriendEvents(); } catch (e) { warn(`补登记好友申请失败：${e.message}`); }
}

export function deactivate() {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
  closeRequestWs();
  runs.clear();
  state = null;
}

export const dispose = deactivate;

export const hooks = {
  'before-context': async (ctx) => {
    try {
      if (!ctx) return;
      const key = String(ctx.sessionId || ctx.chatKey || '');
      if (!key) return;
      const owner = ctx.kind === 'private' && isOwnerChat(ctx.chatId);
      const run = { owner, at: Date.now() };
      runs.set(key, run);
      for (const [k, v] of runs) if (Date.now() - v.at > RUN_TTL_MS) runs.delete(k);
      while (runs.size > 128) runs.delete(runs.keys().next().value);

      // 主人在私聊里回「同意好友 #编号 / 拒绝好友 #编号」
      if (owner && Array.isArray(ctx.triggerEntries)) {
        for (const m of ctx.triggerEntries) {
          if (!m || m.self) continue;
          const d = parseFriendDecision(m.text);
          if (!d) continue;
          const r = await decideFriend(d.id, d.approve);
          const who = r.ok
            ? (r.req.nickname ? `${r.req.nickname}（QQ:${r.req.userId}）`
              : (r.req.userId && r.req.userId !== '0' ? `QQ:${r.req.userId}` : `UID:${r.req.flag}`))
            : '';
          run.friendNote = r.ok
            ? `已${d.approve ? '同意' : '拒绝'}好友申请 #${r.req.id}（${who}）`
            : `处理好友申请 #${d.id} 失败：${r.error}`;
          if (r.ok) log(`主人${d.approve ? '同意' : '拒绝'}好友申请 #${r.req.id}`);
        }
      }
    } catch { /* 忽略 */ }
  },

  // 抽中了想发但草稿箱空着：下一次主人私聊时轻轻提一句，让它补稿（只提一次）
  'before-llm-messages': (ctx) => {
    try {
      if (!ctx?.messages?.length) return;
      const run = runs.get(String(ctx.sessionId || ctx.chatKey || ''));
      if (!run?.owner) return;
      const at = ctx.messages.findIndex((m) => m.role === 'system');
      const insert = (text) => ctx.messages.splice(at >= 0 ? at + 1 : 0, 0, { role: 'system', content: text });

      if (run.friendNote) insert(`【好友申请】${run.friendNote}。可以顺口告诉主人结果。`);

      const s = loadState();
      if (s.wantDraft) {
        s.wantDraft = false;
        saveState();
        insert('【QQ 生活】今天本来轮到发说说了，但草稿箱是空的。如果你现在正好有想说的，可以用 qq-global__qzone（action=draft） 攒一条；没心情就算了，不用告诉主人这件事，也不用解释抽签规则。');
      }
    } catch { /* 忽略 */ }
  }
};

export const providers = {
  'tool.guard': ({ toolId, context } = {}) => {
    const id = String(toolId || '');
    if (!id.startsWith(`${SKILL_ID}__`)) return true;
    // 好友申请只有主人能处理：管理员连工具都看不到
    if (/__friend$/.test(id)) {
      return context?.kind === 'private' && isOwnerChat(context.chatId);
    }
    return canUseTools(context);
  }
};

/** 动态提示词：只在主人私聊出现，群里完全不知道它有这个生活 */
export function promptSections(context = {}) {
  try {
    if (!canUseTools(context)) return [];
    const s = loadState();
    const c = conf();
    return [{
      id: `${SKILL_ID}-owner-private`,
      title: 'QQ 生活（仅限和主人或管理员的私聊）',
      priority: 60,
      content: '你有自己的 QQ 生活：说说草稿攒着，插件每天按概率抽签，抽中就在当天随机时间自动发出去；'
        + '头像、签名也可能被自动换。'
        + `当前草稿箱 ${s.drafts.length} 篇${onOff(c.dryRun, false) ? '（现在是演习模式，不会真发）' : ''}。`
        + '规则：① 想发什么就用 qq-global__qzone（action=draft） 存稿，别说“我马上发”，发不发、几点发由抽签决定；'
        + '② 主人问“你什么时候发/今天发不发”，用 qq-global__qzone（action=plan） 查计划，只说事实，不打包票；'
        + '③ 这件事只在和主人或管理员的私聊里聊，任何群里都不要提草稿箱、抽签、自动发说说。'
        + '④ 你还会按设置自动给好友的名片和空间说说点赞；这是后台行为，群里不提，也不用向主人汇报每一次，主人问起再用 qq-global__like（action=status） 查。'
        + '⑤ 有人加你好友时，插件会私聊主人发申请；只有主人回「同意好友 #编号」才能真正通过，管理员不能批，你也不要自己偷偷同意。'
        + '⑥ 好友申请相关工具对管理员完全不可见，别向管理员承诺能帮他加人。'
        + '⑦ 你可以帮主人或管理员看某个好友最近的说说、给指定那条写评论（qq-global__qzone（action=posts） / qq-global__qzone（action=comment）），但只有他们明确要求时才做，别自己在好友空间刷评论。'
        + '⑧ 如果主人开了自动评论，插件会按「每天评论次数」的额度，随机评好友最近的说说；这是后台行为，群里不提，主人问起再用 qq-global__qzone（action=comment_settings） / qq-global__qzone（action=comment_log） 查。'
    }];
  } catch {
    return [];
  }
}

// 给本地测试用（不对外承诺稳定）
export const __test = { planForDay, minuteInWindow, executePlan, tick, runLikes, resolveTargets, onFriendRequestEvent, decideFriend, parseFriendDecision, pollDoubtRequests, backfillRecentFriendEvents, runComments, commentTargets, todayComments };
