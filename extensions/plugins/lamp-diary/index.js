import { DATA_DIR, getConfig, personaForChat } from '../../src/config.js';
import { chatCompletion, resolveApiKey } from '../../src/llm.js';
import path from 'node:path';
import { createDiaryEngine, validSettings, zonedParts } from './engine.js';

let api = null;
let timer = null;
let busy = false;
let lastMinute = '';
let engine = null;

function settings() { return api?.config?.() || {}; }
function makeEngine() {
  return createDiaryEngine({
    dataDir: path.resolve(DATA_DIR), settings, persona: personaForChat,
    secrets: [resolveApiKey(getConfig()), getConfig()?.snowluma?.httpAccessToken,
      getConfig()?.snowluma?.accessToken],
    model: async (messages) => {
      let r;
      try {
        r = await chatCompletion({ messages, tools: null, temperature: 0.65,
          maxTokens: 1200, skillContext: { thinkingMode: 'off', purpose: 'lamp-diary' } });
      } catch {
        throw Object.assign(new Error('模型请求失败'), { code: 'MODEL_FAILED' });
      }
      const content = r?.message?.content;
      return Array.isArray(content) ? content.map((x) => String(x?.text || '')).join('') : String(content || '');
    }
  });
}

async function tick() {
  if (busy || !engine) return;
  let s, parts;
  try {
    s = settings();
    if (s.enabled !== true || s.autoGenerate !== true) return;
    const zone = validSettings(s);
    parts = zonedParts(Date.now(), zone);
  } catch {
    api?.warn('灯下手记调度配置无效');
    return;
  }
  const key = `${parts.date}T${parts.time}`;
  if (parts.time !== s.dailyTime || key === lastMinute) return;
  lastMinute = key;
  busy = true;
  try {
    const result = await engine.generate({ date: parts.date });
    api?.log('灯下手记定时任务：%s（%s）', result.status, result.date);
  } catch {
    api?.warn('灯下手记定时任务失败');
  } finally { busy = false; }
}

export function setup(a) {
  api = a;
  engine = makeEngine();
}

export function activate() {
  deactivate();
  if (!engine) return;
  timer = setInterval(() => { void tick(); }, 30000);
  timer.unref?.();
}

export function deactivate() {
  if (timer) clearInterval(timer);
  timer = null;
  lastMinute = '';
}

export function dispose() {
  deactivate();
  api = null;
  engine = null;
}

export const providers = {
  'lamp-diary.status': () => {
    try { return { ...engine.status(), timerActive: Boolean(timer) }; }
    catch { return { enabled: false, timerActive: Boolean(timer), error: 'invalid-settings' }; }
  }
};

// 本地隔离测试或受信任的操作脚本可调用；不会注册为日记全文 QQ 工具。
export const internals = {
  trigger: async (date) => engine.generate({ date, manual: true }),
  query: (opts) => engine.query(opts),
  timerActive: () => Boolean(timer)
};
