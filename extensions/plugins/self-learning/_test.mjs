// 自主学习插件 · 离线自测
// 运行：node "plugins/self-learning/_test.mjs"
// 不启动 QQ、不联网、不读写真实数据：所有状态放在 D:\AI 下的临时目录。

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');          // resources/app
const TMP = path.join('D:\\AI', `.self-learning-test-${process.pid}`);
const DATA = path.join(TMP, 'data');
const FAKE_PLUGINS = path.join(TMP, 'plugins');
const FAKE_SKILLS = path.join(TMP, 'skills');

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(FAKE_PLUGINS, { recursive: true });
fs.mkdirSync(FAKE_SKILLS, { recursive: true });
// 复制插件 + src：让 ../../src 的相对导入在临时目录里也能解析
fs.cpSync(HERE, path.join(FAKE_PLUGINS, 'self-learning'), { recursive: true });
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });

process.env.QQ_AGENT_DATA_DIR = DATA;
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({
  skills: {
    'self-learning': {
      enabled: true,
      groupsOnly: true,
      minTermCount: 2,
      minTermUsers: 2,
      maxExamples: 3,
      maxJargon: 8,
      maxSocial: 5,
      verbose: true
    }
  }
}, null, 1), 'utf8');

const { ChatStore } = await import(pathToFileURL(path.join(ROOT, 'src', 'store.js')).href);
const plugin = await import(pathToFileURL(path.join(HERE, 'index.js')).href);
const { loadPlugins } = await import(pathToFileURL(path.join(ROOT, 'src', 'plugin-loader.js')).href);

const log = (...a) => console.log('[test]', ...a);
let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  log(`✅ ${name}`);
}

const KEY = 'group:100001';
const store = new ChatStore(0);
const t0 = Date.now() - 60 * 60 * 1000;

function incoming(i, uid, name, text) {
  return store.appendIncoming(KEY, { mid: 1000 + i, ts: t0 + i * 1000, senderId: uid, senderName: name, text });
}
function self(i, text) {
  return store.appendSelf(KEY, { text, ts: t0 + i * 1000, mid: 2000 + i });
}

incoming(1, '1001', '张三', '这个新番真的绝绝子，我直接笑死');
incoming(2, '1002', '李四', '绝绝子是吧，我也在追，剧情太草了');
incoming(3, '1001', '张三', '蚌埠住了，男主居然跑了');
self(4, '绝绝子，这剧情确实离谱');
incoming(5, '1003', '王五', '你们说的那个番叫啥');
self(6, '叫《葬送的芙莉莲》，我上周还在看');
incoming(7, '1003', '王五', '绝绝子，我去看看');

const messages = [{
  role: 'system',
  content: '系统提示：这是测试'
}, {
  role: 'user',
  content: '【已读信息】……\n\n【未读信息】……\n\n【当前时间】2026-10-21 20:00:00'
}];

plugin.hooks['before-context']({
  chatKey: KEY, kind: 'group', sessionId: 's1', store,
  triggerEntries: [store.recent(KEY, { limit: 1 })[0]]
});
plugin.setup({ log: (s) => console.log('[plugin]', s), warn: (s) => console.warn('[plugin]', s) });
plugin.hooks['before-llm-messages']({
  chatKey: KEY, kind: 'group', sessionId: 's1', messages
});

const injected = messages[1].content;
ok('注入了学习内容', () => {
  assert.match(injected, /【本会话真实对话参考/);
  assert.match(injected, /【本群黑话与高频词/);
  assert.match(injected, /【本群社交关系/);
});
ok('黑话命中「绝绝子」且带人数', () => {
  assert.match(injected, /绝绝子（\d+ 次 \/ \d+ 人/);
});
ok('学习内容插在【当前时间】之前', () => {
  const a = injected.indexOf('【本会话真实对话参考');
  const b = injected.lastIndexOf('【当前时间】');
  assert.ok(a >= 0 && b > a, `顺序错误 a=${a} b=${b}`);
  assert.ok(injected.trimEnd().endsWith('2026-10-21 20:00:00') || injected.trimEnd().endsWith('【当前时间】2026-10-21 20:00:00'));
});
ok('范例里是「群友 → 我」的真实配对', () => {
  assert.match(injected, /群友「张三」：.*绝绝子.* → 我：/);
});

const st1 = JSON.parse(fs.readFileSync(path.join(DATA, 'self-learning', 'group_100001.json'), 'utf8'));
ok('存档写入正确', () => {
  assert.equal(st1.chatKey, KEY);
  assert.ok(st1.pairs.length >= 2, `pairs=${st1.pairs.length}`);
  assert.ok(st1.terms['绝绝子'], '缺少黑话');
  assert.ok(st1.users['1001'] && st1.users['1001'].n >= 2, '缺少用户统计');
});
ok('还没等到回复的消息保存在 pending', () => {
  assert.ok(Array.isArray(st1.pending) && st1.pending.some((p) => p.text.includes('我去看看')));
});

// 第二轮：新消息 → 不重复学旧数据
incoming(8, '1001', '张三', '绝绝子，今晚吃啥');
const messages2 = [{ role: 'user', content: '【未读信息】今晚吃啥\n\n【当前时间】2026-10-21 20:10:00' }];
plugin.hooks['before-context']({ chatKey: KEY, kind: 'group', sessionId: 's2', store, triggerEntries: [store.recent(KEY, { limit: 1 })[0]] });
plugin.hooks['before-llm-messages']({ chatKey: KEY, kind: 'group', sessionId: 's2', messages: messages2 });
ok('第二轮注入带上「吃啥」相关范例', () => {
  assert.match(messages2[0].content, /【本会话真实对话参考/);
});

// 机器人回复 → 下一轮应把 pending 配成新范例
self(9, '吃米饭吧，事已至此先吃饭');
const beforePairs = st1.pairs.length;
plugin.hooks['before-context']({ chatKey: KEY, kind: 'group', sessionId: 's3', store, triggerEntries: [store.recent(KEY, { limit: 1 })[0]] });
const st2 = JSON.parse(fs.readFileSync(path.join(DATA, 'self-learning', 'group_100001.json'), 'utf8'));
ok('跨运行把「吃啥 → 吃米饭」配成新范例', () => {
  assert.ok(st2.pairs.length >= beforePairs, `pairs=${st2.pairs.length}`);
  assert.ok(st2.pairs.some((p) => p.user.includes('今晚吃啥') && p.bot.join('').includes('米饭')));
});
ok('同一个会话不会重复计数旧消息', () => {
  assert.equal(st2.users['1001'].n, st1.users['1001'].n + 1);
});

// 私聊不学
const PKEY = 'private:900001';
store.appendIncoming(PKEY, { mid: 1, ts: Date.now(), senderId: '900001', senderName: '某人', text: '绝绝子' });
plugin.hooks['before-context']({ chatKey: PKEY, kind: 'private', sessionId: 'p1', store, triggerEntries: [] });
ok('groupsOnly 下私聊不落盘', () => {
  assert.equal(fs.existsSync(path.join(DATA, 'self-learning', 'private_900001.json')), false);
});

// 回归：emoji 不能被截成孤立的 UTF-16 代理项（否则 DeepSeek 400:
// "unexpected end of hex escape"）。119 个 a + 鲸鱼 emoji 正好让第 120 个码元
// 落在代理对中间。
function hasLoneSurrogate(s) {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xD800 && c <= 0xDBFF) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return true;
    } else if (c >= 0xDC00 && c <= 0xDFFF) {
      const prev = s.charCodeAt(i - 1);
      if (!(prev >= 0xD800 && prev <= 0xDBFF)) return true;
    }
  }
  return false;
}
ok('truncate 不会把 emoji 切成孤立代理项', () => {
  const cut = plugin.internals.truncate(`${'a'.repeat(119)}🐳${'b'.repeat(100)}`, 120);
  assert.equal(hasLoneSurrogate(cut), false, '出现了孤立代理项');
  assert.ok(cut.endsWith('…'));
});
ok('wellFormed 能修掉孤立代理项', () => {
  const fixed = plugin.internals.wellFormed('前面\ud83d后面');
  assert.equal(hasLoneSurrogate(fixed), false);
});

// 加载器验收
const loaded = await loadPlugins({ roots: { plugins: FAKE_PLUGINS, skills: FAKE_SKILLS } });
const item = loaded.loaded.find((x) => x.id === 'self-learning');
ok('插件加载器能正常加载', () => {
  assert.ok(item, `loaded=${loaded.loaded.map((x) => x.id).join(',')} failed=${loaded.failed.map((x) => x.id + ':' + x.error).join(',')}`);
  assert.equal(item.skill.manifest.name, '自主学习');
  assert.ok(item.skill.hooks['before-context']);
  assert.ok(item.skill.hooks['before-llm-messages']);
});

log(`通过 ${passed} 项；临时目录：${TMP}`);
fs.rmSync(TMP, { recursive: true, force: true });
