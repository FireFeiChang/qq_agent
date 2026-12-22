// 自动同意好友请求与加群邀请（确定性型 → plugins/）
//
// ── 为什么它是插件而不是技能 ────────────────────────────────────────────────
// 按开发规范的判据「规则能写死 → 插件；要理解人话 → 技能」，这里三条全中前
// 者：触发条件是协议事件（有人请求加好友 / 拉群），判定是数值比较（QQ 等级
// ≥ 20），动作是固定接口调用（同意）。没有一步需要模型理解自然语言，所以
// 绝不能注册成工具交给模型判断 —— 那是把一件必然该做的事变成"看模型心情"。
//
// ── 它在整条链路里的位置 ──────────────────────────────────────────────────
//   协议端 ──WS 事件──▶ OneBotClient.onEvent
//                       └─▶ app.js handleOneBotEvent
//                            └─▶ post_type === 'request'
//                                 └─▶ 能力 onebot.request-handler（本文件提供）
//                                      └─▶ HTTP API set_friend_add_request /
//                                          set_group_add_request
//
// ⚠️ 核心原样不含请求事件分支（只处理 message / notice），所以本插件配套一处
//    核心改动：src/app.js 的 handleOneBotEvent 里新增 request 分发。这条线是
//    按能力名接的（核心不认识本插件的名字），所以本插件被删掉/禁用时，核心
//    行为**完全回退**到从前：请求事件被安静忽略，只是日志里提示一次。
//
// ── 三个已知的坑（都按"静默失效"处理过，不是拍脑袋）──────────────────────
// 1. set_friend_add_request / set_group_add_request 的 flag 是**一次性凭据**
//    （协议端参数定义：flag 为非空字符串，approve 默认 true）。它不能缓存后
//    隔很久再用 —— 所以这里不做"攒一批再处理"，收到即判定。
// 2. 好友请求的 flag 里含请求附言，必须原样回传；群请求还要带 sub_type
//    （add | invite），否则协议端分不清是"别人申请入群"还是"邀请入群"。
// 3. get_stranger_info 的等级字段是 qq_level / level 两个名字之一，且**只在
//    命中资料时才有**。取不到时必须走"查不到等级"分支，绝不能默认当 0 级又
//    默认放行 —— 那等于等级门槛失效（见 onLevelUnknown 的默认值 hold）。
//
// 依赖的都是 OneBot v11 标准接口，本机协议端（SnowLuma）三个都已实现：
//   get_stranger_info / set_friend_add_request / set_group_add_request

import { randomUUID } from 'node:crypto';

/** 本插件提供的能力名（与 src/app.js 里取用的字符串必须完全一致）。 */
const CAPABILITY = 'onebot.request-handler';

let log = (...args) => console.log('[auto-approve]', ...args);
let warn = (...args) => console.warn('[auto-approve]', ...args);
let error = (...args) => console.error('[auto-approve]', ...args);
let settings = () => ({});

/** 等级查询失败原因 -> 人话（用于日志与状态提示，免得只说"查不到"）。 */
const LEVEL_FAIL_TEXT = {
  api_error: '协议端接口调用失败',
  no_user_id: '事件里没有 QQ 号',
  empty_result: '协议端返回了空资料',
  no_level_field: '资料里没有等级字段（对方隐藏资料或协议端未返回）',
  not_ready: '协议端刚启动，还没就绪',
  unsupported: '协议端不支持查询陌生人资料（get_stranger_info）'
};

// ── 小工具 ──────────────────────────────────────────────────────────────────

function str(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  return String(value).trim() || fallback;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** 把配置里的名单文本切成数组：逗号 / 空格 / 换行 / 顿号都认。 */
function parseList(text) {
  return String(text || '')
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * 读事件里的可读昵称。
 * ⚠️ 用 String(x) 而不是 x || y：QQ 号 "0" 这种假值会被 `||` 吃掉，
 * 在这里表现为"昵称莫名其妙变成群号"，非常难查。
 */
function displayName(info, fallbackId) {
  return str(info?.nickname ?? info?.card ?? info?.name, String(fallbackId ?? ''));
}

/**
 * 取 QQ 等级。
 *
 * 返回 { ok: true, level, source, info } 或 { ok: false, code, info? }。
 * info 是拿到的原始资料（可能没等级但有昵称）—— 通过返回值传出去，不用
 * 函数属性之类的旁路（那种写法在并发请求下会把别人的资料串进来）。
 * source 说明等级是从哪条路拿到的，日志里带上它，"为什么这个号判成 20 级"
 * 才有据可查（好友资料和陌生人资料在协议端是两条不同的路）。
 */
async function getQQLevel(onebot, userId) {
  const uid = str(userId);
  if (!uid) return { ok: false, code: 'no_user_id' };
  const uidNum = Number(uid);
  if (!Number.isFinite(uidNum)) return { ok: false, code: 'no_user_id' };

  // ① 好友资料优先：已经是好友的号（重复请求、或加群请求里请求人已在好友列表）
  //    走 get_friend_info 更快，而且这条路上有备注名。
  const attempts = [
    {
      source: 'friend',
      action: 'get_friend_info',
      params: { user_id: uidNum },
      notReadyRe: /not\s*friend|好友|不存在|no\s*such/i
    },
    {
      source: 'stranger',
      action: 'get_stranger_info',
      params: { user_id: uidNum },
      notReadyRe: /not\s*ready|未登录|not\s*login|离线/i
    }
  ];

  let lastCode = 'empty_result';
  let lastInfo = null;
  for (const attempt of attempts) {
    let info = null;
    try {
      info = await onebot.call(attempt.action, attempt.params);
    } catch (err) {
      const text = String(err?.message ?? err);
      // 协议端不支持这个接口 -> 直接换下一条路（不是错误，是能力差异）
      if (/unsupported|not\s*found|未知|不支持|404/.test(text)) {
        lastCode = 'unsupported';
        continue;
      }
      // "还不是好友"属于预期：换陌生人接口继续
      if (attempt.notReadyRe.test(text)) {
        lastCode = 'not_ready';
        continue;
      }
      lastCode = 'api_error';
      if (bool(settings().debug, false)) warn(`查 ${attempt.action}(${uid}) 失败：${text}`);
      continue;
    }
    if (!info || typeof info !== 'object') {
      lastCode = 'empty_result';
      continue;
    }
    // 等级字段两个名字都认（SnowLuma 的 returnsSchema：qq_level 与 level 同义）
    const raw = info.qq_level ?? info.level;
    const level = Number(raw);
    if (Number.isFinite(level) && level > 0) {
      return { ok: true, level, source: attempt.source, info };
    }
    lastCode = 'no_level_field';
    // 资料拿到了但没等级：留着这条资料，昵称至少能用上
    if (!lastInfo) lastInfo = info;
  }
  return { ok: false, code: lastCode, info: lastInfo };
}

/** 取群资料里的群名（失败无所谓，纯装饰）。 */
async function getGroupName(onebot, groupId) {
  try {
    const info = await onebot.call('get_group_info', { group_id: Number(groupId) });
    return str(info?.group_name ?? info?.name, '');
  } catch {
    return '';
  }
}

/**
 * 按开关决定要不要处理这一类请求。
 * @returns {{handle: boolean, why: string}}
 */
function routeRequest(event, s) {
  const type = str(event.request_type || event.sub_type).toLowerCase();
  // 用 != null 而不是真值判断：group_id 为 0 或 "0" 时真值判断会误判成"私聊请求"
  const hasGroup = event.group_id !== null && event.group_id !== undefined && String(event.group_id) !== '';
  if (type === 'friend') {
    return bool(s.handleFriend, true) ? { handle: true } : { handle: false, why: '加好友请求已关闭' };
  }
  if (type === 'group') {
    const sub = str(event.sub_type || type).toLowerCase();
    // invite = 有人邀请机器人入群；add = 有人申请加入机器人已在的群
    const isInvite = !hasGroup ? false : (sub === 'invite' || sub === '');
    if (sub === 'add' || sub === 'apply') {
      return bool(s.handleGroupApply, false)
        ? { handle: true }
        : { handle: false, why: '「申请加入本群」按设置不自动处理（属管理员事务）' };
    }
    if (isInvite) {
      return bool(s.handleGroupInvite, true) ? { handle: true } : { handle: false, why: '加群邀请已关闭' };
    }
    return { handle: false, why: `不认识的加群子类型：${sub || '(空)'}` };
  }
  // 没写 request_type：按有没有 group_id 猜（宽松兼容不同协议端）
  if (hasGroup) {
    return bool(s.handleGroupInvite, true) ? { handle: true } : { handle: false, why: '加群邀请已关闭' };
  }
  return bool(s.handleFriend, true) ? { handle: true } : { handle: false, why: '加好友请求已关闭' };
}

/** 同意请求。flag 与 sub_type 都要原样回传。 */
async function approve(onebot, { isGroup, flag, subType }) {
  if (isGroup) {
    // ⚠️ SnowLuma 的 params 定义是 sub_type 可选、另有 type 兼容字段；
    //    这里显式给 sub_type（add | invite），不要留空让它自己猜。
    return onebot.call('set_group_add_request', {
      flag,
      sub_type: subType || 'add',
      approve: true
    });
  }
  return onebot.call('set_friend_add_request', { flag, approve: true });
}

/** 拒绝请求（只在 onLevelUnknown === 'reject' 时才会走到）。 */
async function reject(onebot, { isGroup, flag, subType, reason = '' }) {
  if (isGroup) {
    return onebot.call('set_group_add_request', {
      flag,
      sub_type: subType || 'add',
      approve: false,
      reason
    });
  }
  return onebot.call('set_friend_add_request', { flag, approve: false });
}

/** 通知内容占位符替换。 */
function renderNotify(template, vars) {
  return String(template || '').replace(/\{(who|qq|level|kind|group)\}/g, (_m, key) => str(vars[key], ''));
}

// ── 模块级状态（热重载会重建，属于设计预期：状态是过程性的，不是配置）──────

/** 等级查询的时间戳窗口（限流用）。 */
const queryTimes = [];
/** 同意动作的串行化尾链（保证两次同意之间有间隔、不并发）。 */
let approveChain = Promise.resolve();
/** 通知私信的目标（本进程内发现一次就复用，避免每条通知多发一次 get_login_info）。 */
let selfIdCache = '';

function takeQuerySlot(limitPerMinute) {
  const now = Date.now();
  const limit = Math.max(0, Math.floor(num(limitPerMinute, 12)));
  while (queryTimes.length && now - queryTimes[0] > 60000) queryTimes.shift();
  if (limit <= 0) return false;          // 0 = 关闭等级查询（全部按"查不到"处理）
  if (queryTimes.length >= limit) return false;
  queryTimes.push(now);
  return true;
}

/** 把同意动作排进串行链，两个动作之间留出 minIntervalMs。 */
function enqueueApprove(job) {
  const run = approveChain.then(async () => {
    const gap = Math.max(0, num(settings().minIntervalMs, 500));
    if (gap) await sleep(gap);
    return job();
  });
  // 链条不能因为单次失败而断掉（否则后续请求永远排在死掉的 then 后面）
  approveChain = run.then(() => undefined, () => undefined);
  return run;
}

async function notifySelf(onebot, text) {
  try {
    if (!selfIdCache) {
      const cache = onebot.selfInfo ?? onebot.self_info;
      selfIdCache = str(cache?.user_id, '');
    }
    // ⚠️ 不能只读 selfInfo：连上协议端后 get_login_info 若失败（协议端慢启动），
    //    selfInfo 会一直是 null，只靠它就等于"通知永远发不出去且毫无提示"。
    //    这里主动补拉一次，并把结果写回缓存。
    if (!selfIdCache) {
      const me = await onebot.call('get_login_info');
      selfIdCache = str(me?.user_id, '');
    }
    if (!selfIdCache) {
      warn('拿不到自己的 QQ 号（get_login_info 无结果），本次通知跳过');
      return;
    }
    await onebot.sendText('private', selfIdCache, text);
  } catch (err) {
    // 通知失败绝不能影响"已经同意成功"这个事实，只记日志
    warn(`给自己发通知失败：${err?.message ?? err}`);
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

/**
 * 处理一个请求事件。
 * @param {{ event: object, onebot: object }} args 由核心的 request 分发传入
 * @returns {Promise<{handled: boolean, summary: string}>} summary 会被核心打进日志
 */
async function handleRequest({ event, onebot } = {}) {
  const s = settings();
  const debug = bool(s.debug, false);
  if (debug) log('收到请求事件：', JSON.stringify(event));

  // OneBotClient 必传：没有它就没有任何 QQ 调用能力，直接说明白而不是静默返回
  if (!onebot || typeof onebot.call !== 'function') {
    return { handled: false, summary: '拿不到 OneBot 客户端，无法处理（核心版本过旧？）' };
  }
  if (bool(s.enabled, true) === false) {
    return { handled: false, summary: '插件总开关已关闭，未处理' };
  }

  const flag = str(event.flag ?? event.request_id ?? event.id ?? '');
  if (!flag) {
    // flag 是处理请求的唯一凭据。没有它就只能看着 —— 明确报出来，
    // 而不是"看起来处理了其实什么也没发生"。
    return { handled: false, summary: '事件里没有 flag，无法同意（协议端实现差异，请把控制台日志发给开发者）' };
  }

  const isGroup = event.group_id !== null && event.group_id !== undefined && String(event.group_id) !== ''
    ? (str(event.request_type || event.sub_type).toLowerCase() === 'group' || str(event.request_type) === '')
    : false;
  const groupId = isGroup ? str(event.group_id) : '';
  const subType = str(event.sub_type || event.request_type, isGroup ? 'invite' : '').toLowerCase();
  const userId = str(event.user_id ?? event.sender_id ?? '');
  const comment = str(event.comment, '');

  // ① 这一类请求要不要处理
  const route = routeRequest(event, s);
  const kindText = str(event.request_type).toLowerCase() === 'friend' || (!isGroup && subType === 'friend')
    ? '好友请求'
    : (subType === 'add' || subType === 'apply' ? '入群申请' : '加群邀请');
  if (!route.handle) {
    return { handled: false, summary: `不处理（${route.why}）：${kindText} ${userId || groupId}` };
  }

  // ② 群名单过滤：只在名单里才放行（留空 = 不限）
  const allow = parseList(s.groupAllowlist);
  if (isGroup && allow.length) {
    if (!allow.includes(groupId)) {
      return { handled: false, summary: `${kindText} 群 ${groupId} 不在名单里，不处理` };
    }
    // 名单非空时，"入群申请"同样只认名单里的群（上面已判断），行为一致
  }

  // ③ 限流：等级查询是唯一有成本的动作，也是被刷的入口
  if (!takeQuerySlot(s.maxQueriesPerMinute)) {
    return { handled: false, summary: `本分钟等级查询次数已用尽，${kindText} 暂不处理（不会误同意）` };
  }

  // ④ 查等级
  const lv = await getQQLevel(onebot, userId);
  const info = lv.info;
  const who = displayName(info, userId || (isGroup ? groupId : ''));
  const level = lv.ok ? lv.level : 0;
  const minLevel = num(s.minLevel, 20);

  if (debug) {
    log(`判定：${kindText} user=${userId || '(无)'} group=${groupId || '(无)'} `
      + `level=${lv.ok ? lv.level : `未知(${lv.code})`} 来源=${lv.ok ? lv.source : '-'} 门槛=${minLevel}`);
  }

  // ⑤ 定决策
  let decision;
  let why;
  if (lv.ok) {
    decision = level >= minLevel ? 'accept' : 'hold';
    why = level >= minLevel ? `等级 ${level} ≥ ${minLevel}` : `等级 ${level} < ${minLevel}`;
  } else {
    const fallback = str(s.onLevelUnknown, 'hold').toLowerCase();
    decision = fallback === 'accept' ? 'accept' : (fallback === 'reject' ? 'reject' : 'hold');
    why = `查不到等级（${LEVEL_FAIL_TEXT[lv.code] || lv.code}）→ 按设置${decision === 'accept' ? '同意' : decision === 'reject' ? '拒绝' : '不处理'}`;
  }

  // ⑥ 执行
  const label = `${kindText}${who ? ` ${who}` : ''}(${userId || groupId})`;
  if (decision === 'hold') {
    return { handled: false, summary: `不处理：${label} —— ${why}（请求留在 QQ 里等你手动点）` };
  }

  if (bool(s.dryRun, false)) {
    return {
      handled: false,
      summary: `【演练】本来会${decision === 'accept' ? '同意' : '拒绝'}：${label} —— ${why}（演练模式未真的动作）`
    };
  }

  try {
    await enqueueApprove(() => (decision === 'accept'
      ? approve(onebot, { isGroup, flag, subType })
      : reject(onebot, { isGroup, flag, subType, reason: '未达到自动通过的门槛' })));
  } catch (err) {
    // 这里是真正需要人看见的失败：请求还在，可能已过期，必须说清是哪个
    const text = String(err?.message ?? err);
    error(`处理失败（${label}）：${text}`);
    return { handled: false, summary: `❌ ${decision === 'accept' ? '同意' : '拒绝'}失败：${label} —— ${text}` };
  }

  // 群名只用于日志与通知，同意成功后顺手取一次（失败不影响结果）
  const groupName = isGroup ? await getGroupName(onebot, groupId) : '';
  const levelText = lv.ok ? String(level) : '未知';
  const summary = `${decision === 'accept' ? '已同意' : '已拒绝'}：${label}`
    + `${isGroup && groupName ? `（群「${groupName}」）` : ''} —— ${why}`;
  log(summary);

  if (decision === 'accept' && bool(s.notifySelf, false)) {
    await notifySelf(onebot, renderNotify(s.notifyTemplate, {
      who: who || userId,
      qq: userId,
      level: levelText,
      kind: kindText,
      group: groupName || groupId
    }));
  }

  return { handled: true, summary };
}

// ── 生命周期 ────────────────────────────────────────────────────────────────

/** 新入口（优先于旧 register）。 */
export function setup(api) {
  if (typeof api?.config === 'function') settings = api.config;
  if (typeof api?.log === 'function') log = api.log;
  if (typeof api?.warn === 'function') warn = api.warn;
  if (typeof api?.error === 'function') error = api.error;
  log(`已就绪：门槛 ${num(settings().minLevel, 20)} 级`
    + `${bool(settings().dryRun, false) ? '，演练模式（不会真的同意）' : ''}`
    + `${bool(settings().enabled, true) === false ? '，总开关已关闭' : ''}`);
}

// 兼容旧入口名（两种入口加载器都支持，写两个不会冲突）
export const register = setup;

/**
 * 能力：把请求事件交给本插件判定。
 * 核心按能力名取用，取不到就整块回退（等同于没装本插件）。
 * ⚠️ 这里的键必须与 plugin.json 的 capabilities 完全一致 ——
 *    声明了却没有对应键，UI 会把它显示成"声明了能力但未提供实现"。
 */
export const providers = {
  [CAPABILITY]: (args = {}) => handleRequest(args)
};

/** 可用性自检：UI 上的"依赖未就绪"就来自这里。 */
export function available() {
  const s = settings();
  if (bool(s.enabled, true) === false) return { ok: false, reason: '总开关已关闭' };
  return { ok: true };
}

/** 测试 / 排障用的内部导出（不影响加载器）。 */
export const internals = {
  parseList, routeRequest, renderNotify, getQQLevel, handleRequest,
  resetState: () => { queryTimes.length = 0; approveChain = Promise.resolve(); selfIdCache = ''; },
  requestId: () => randomUUID()
};
