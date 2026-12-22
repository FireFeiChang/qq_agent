/**
 * Client half of @local/dsh-qqagent.
 *
 * Three surfaces on top of the host relay at /dsh-qqagent:
 *   - a sidebar row + main page with four tabs (总览 / 监听 / 配置 / 测试),
 *   - a Settings section with the same switch and status lights,
 *   - nothing that frames the project's own console: every value on screen is
 *     read from the project's HTTP API, and every action is one of its own
 *     endpoints. Its data directory is never copied or rewritten.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-qqagent',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'dsh-qqagent'
    const ROW_ID = 'qqagent'
    const ORDER = 25
    const STYLE_ID = 'dsh-qqagent-style'
    const LOG_ID = 'dsh-qqagent-log'
    const BASE = '/dsh-qqagent'

    const DICT = {
      zh: {
        'entry.label': 'QQ Agent',
        'row.title': 'QQ Agent',
        'row.sub': '本地 QQ 机器人：起停、监听、配置',
        'nav.label': 'QQ Agent',
        'tab.overview': '总览',
        'tab.watch': '监听',
        'tab.config': '配置',
        'tab.test': '测试',
        'state.stopped': '已停止',
        'state.starting': '启动中',
        'state.snowluma': '等 SnowLuma',
        'state.onebot': '连 OneBot',
        'state.ready': '就绪',
        'state.failed': '启动失败',
        'state.unknown': '状态未知',
        start: '启动',
        stop: '停止',
        pause: '暂停',
        resume: '恢复',
        launchQQ: '启动便携 QQ',
        launchSnow: '启动 SnowLuma',
        openConsole: '打开原控制台',
        openSnowluma: '打开 SnowLuma',
        snowlumaOff: '先启动 SnowLuma 再打开它的网页',
        refresh: '刷新',
        core: '核心进程',
        onebot: 'OneBot',
        snowluma: 'SnowLuma',
        qq: '便携 QQ',
        port: '端口',
        pid: 'PID',
        version: '版本',
        dataDir: '数据目录',
        logs: '日志',
        noLogs: '还没有日志',
        conflict: 'SurfCore 桥接正跑在 :3100，会和这里抢同一套 SnowLuma',
        forceStart: '仍要启动（会和 SurfCore 抢）',
        'browser.title': '浏览器',
        'browser.hint': '等同 Ctrl+T 那个浏览器，开在右侧边栏',
        'browser.open': '在 DSH 里打开',
        'browser.external': '系统浏览器',
        'browser.foot': '地址栏支持 HTTP(S)，回车即开；本机服务直接填 127.0.0.1 即可',
        'browser.inline': '面板内预览控制台',
        'browser.hideInline': '收起面板内预览',
        'browser.reload': '重新载入',
        startFailed: '启动失败',
        usageTitle: '用量（近 7 天）',
        usageNote: '数字来自项目自己的 /api/usage/stats，账本仍在项目 data 目录里',
        cost: '花费',
        tokens: '令牌',
        inOut: '输入 / 输出',
        cacheHit: '缓存命中',
        runs: '运行次数',
        searches: '联网搜索',
        byDay: '按天',
        byModel: '按模型',
        personaPreview: '系统提示词预览',
        personaPreviewNote: '{n} 个工具声明，这里只显示提示词正文',
        chatImpressions: '会话级印象（只读）',
        skillSummary: '技能 {total} 个：启用 {active} / 停用 {disabled} / 异常 {broken}',
        memberEdit: '改这个人的记忆',
        notInstalled: '找不到 QQ-agent 项目，检查 projectDir',
        external: '这个实例不是本插件启动的（可能是手动开的 .bat），停止会一并结束它',
        events: '事件',
        waitEvents: '等核心起来后才有事件',
        groups: '群',
        friends: '好友',
        usage: '用量',
        configLoad: '正在读取配置',
        save: '保存',
        saved: '已保存',
        saveFail: '保存失败',
        allowPrivate: '私聊白名单',
        allowGroups: '群白名单',
        denyGroups: '群黑名单',
        personaName: '机器人名字',
        personaNick: '群名字',
        proactive: '主动发言',
        sendGap: '最小 / 最大间隔（毫秒）',
        onePerLine: '每行一个号码',
        testProvider: '测试全部 Provider',
        testApi: '测试当前接口',
        skillsCaps: '技能能力',
        checkUpdate: '检查更新',
        result: '结果',
        run: '执行',
        off: '关',
        on: '开',
        'tab.sessions': '会话',
        'tab.archive': '存档',
        'tab.memory': '记忆',
        'tab.usage': '用量',
        'tab.persona': '人设',
        'tab.models': '模型',
        'tab.skills': '技能',
        'tab.system': '系统',
        loading: '读取中',
        empty: '这里还是空的',
        detail: '详情',
        close: '收起',
        open: '打开',
        remove: '删除',
        confirmRemove: '确定删除？再点一次确认',
        clearFinished: '清理已结束',
        titleLine: '条目',
        count: '数量',
        keyConfigured: '已配置密钥',
        keyMissing: '未配置密钥',
        testOne: '测试这个',
        testChat: '测试对话',
        refreshPrices: '刷新价目',
        reload: '重载',
        cleanup: '清理',
        capabilities: '能力清单',
        reset: '重置数据',
        resetHint: '输入 RESET 才会执行，这条不可恢复',
        rawConfig: '原始配置（JSON）',
        apply: '写回',
        saveOk: '已写入',
      },
      en: {
        'entry.label': 'QQ Agent',
        'row.title': 'QQ Agent',
        'row.sub': 'Local QQ bot: start/stop, watch, configure',
        'nav.label': 'QQ Agent',
        'tab.overview': 'Overview',
        'tab.watch': 'Live',
        'tab.config': 'Config',
        'tab.test': 'Test',
        'state.stopped': 'Stopped',
        'state.starting': 'Starting',
        'state.snowluma': 'Waiting for SnowLuma',
        'state.onebot': 'Waiting for OneBot',
        'state.ready': 'Ready',
        'state.failed': 'Failed to start',
        'state.unknown': 'Unknown',
        start: 'Start',
        stop: 'Stop',
        pause: 'Pause',
        resume: 'Resume',
        launchQQ: 'Launch portable QQ',
        launchSnow: 'Launch SnowLuma',
        openConsole: 'Open original console',
      openSnowluma: 'Open SnowLuma',
      snowlumaOff: 'Start SnowLuma first, then open its page',
        refresh: 'Refresh',
        core: 'Core process',
        onebot: 'OneBot',
        snowluma: 'SnowLuma',
        qq: 'Portable QQ',
        port: 'Port',
        pid: 'PID',
        version: 'Version',
        dataDir: 'Data dir',
        logs: 'Logs',
        noLogs: 'No log lines yet',
        conflict: 'SurfCore bridge is listening on :3100 and shares the same SnowLuma.',
        forceStart: 'Start anyway (shares SnowLuma)',
      'browser.title': 'Browser',
      'browser.hint': 'The same tab as Ctrl+T, docked on the right',
      'browser.open': 'Open in DSH',
      'browser.external': 'System browser',
      'browser.foot': 'HTTP(S) only; press Enter to go. Loopback services: 127.0.0.1.',
      'browser.inline': 'Preview console inline',
      'browser.hideInline': 'Hide inline preview',
      'browser.reload': 'Reload',
        startFailed: 'Start failed',
        usageTitle: 'Usage (last 7 days)',
        usageNote: 'Numbers come from the project\'s own /api/usage/stats; the ledger stays in its data directory.',
        cost: 'Cost',
        tokens: 'Tokens',
        inOut: 'In / out',
        cacheHit: 'Cache hit',
        runs: 'Runs',
        searches: 'Web searches',
        byDay: 'By day',
        byModel: 'By model',
        personaPreview: 'System prompt preview',
        personaPreviewNote: 'Includes {n} tool declarations; only the prompt text is shown.',
        chatImpressions: 'Chat-level impressions (read only)',
        skillSummary: 'Skills: {total} total, {active} active, {disabled} disabled, {broken} broken',
        memberEdit: 'Edit this person\'s memory',
        notInstalled: 'QQ-agent project not found check projectDir.',
        external: 'This instance was not started here; stopping it ends that one too.',
        events: 'Events',
        waitEvents: 'Events appear once the core is up',
        groups: 'Groups',
        friends: 'Friends',
        usage: 'Usage',
        configLoad: 'Reading config',
        save: 'Save',
        saved: 'Saved',
        saveFail: 'Save failed',
        allowPrivate: 'Private allowlist',
        allowGroups: 'Group allowlist',
        denyGroups: 'Group blocklist',
        personaName: 'Bot name',
        personaNick: 'Display name',
        proactive: 'Proactive messages',
        sendGap: 'Min / max gap (ms)',
        onePerLine: 'One number per line',
        testProvider: 'Test all providers',
        testApi: 'Test current endpoint',
        skillsCaps: 'Skill capabilities',
        checkUpdate: 'Check updates',
        result: 'Result',
        run: 'Run',
        off: 'Off',
        on: 'On',
        'tab.sessions': 'Sessions',
        'tab.archive': 'Archive',
        'tab.memory': 'Memory',
        'tab.usage': 'Usage',
        'tab.persona': 'Persona',
        'tab.models': 'Models',
        'tab.skills': 'Skills',
        'tab.system': 'System',
        loading: 'Loading',
        empty: 'Nothing here yet',
        detail: 'Details',
        close: 'Collapse',
        open: 'Open',
        remove: 'Delete',
        confirmRemove: 'Click again to delete',
        clearFinished: 'Clear finished',
        titleLine: 'Item',
        count: 'Count',
        keyConfigured: 'Key set',
        keyMissing: 'No key',
        testOne: 'Test this',
        testChat: 'Test chat',
        refreshPrices: 'Refresh prices',
        reload: 'Reload',
        cleanup: 'Cleanup',
        capabilities: 'Capabilities',
        reset: 'Reset data',
        resetHint: 'Type RESET to confirm; this cannot be undone',
        rawConfig: 'Raw config (JSON)',
        apply: 'Write back',
        saveOk: 'Written',
      },
    }

    const CSS = `
.qa-page { padding: 20px 24px 36px; max-width: 1180px; color: var(--dsw-alias-label-primary);
  height: 100%; max-height: calc(100vh - 24px); box-sizing: border-box; overflow-y: auto; }
.qa-split { display: grid; grid-template-columns: minmax(240px, 320px) 1fr; gap: 12px; align-items: stretch; }
.qa-split-l { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; overflow: hidden;
  display: flex; flex-direction: column; height: 66vh; background: var(--dsw-alias-bg-layer-1); }
.qa-split-head { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; color: var(--dsw-alias-label-secondary); }
.qa-split-list { overflow-y: auto; flex: 1 1 auto; min-height: 0; overscroll-behavior: contain; }
.qa-split-r { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; padding: 14px;
  height: 66vh; overflow-y: auto; background: var(--dsw-alias-bg-layer-1); }
.qa-split-body { display: block; }
@media (max-width: 860px) {
  .qa-split { grid-template-columns: 1fr; }
  .qa-split-l { height: 40vh; }
  .qa-split-r { height: auto; max-height: 60vh; }
}
.qa-stat { padding: 12px 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1); }
.qa-stat-k { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.qa-stat-v { margin-top: 5px; font-size: 21px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -.4px; }
.qa-stat-x { margin-top: 3px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.qa-stat-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-top: 12px; }
.qa-msg { display: grid; grid-template-columns: 74px 1fr; gap: 10px; padding: 7px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12.5px; line-height: 1.5; }
.qa-msg:last-child { border-bottom: none; }
.qa-msg-h { color: var(--dsw-alias-label-secondary); font-size: 11.5px; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.qa-msg-t { min-width: 0; overflow-wrap: anywhere; }
.qa-msg[data-self="true"] .qa-msg-h { color: var(--dsw-alias-brand-primary, #4d6bfe); }
.qa-fold { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; margin-bottom: 10px;
  background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.qa-fold-h { display: flex; align-items: center; gap: 8px; width: 100%; padding: 11px 14px; border: none;
  background: transparent; color: inherit; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-align: left; }
.qa-fold-h:hover { background: var(--dsw-alias-bg-layer-2); }
.qa-fold-n { margin-left: auto; font-weight: 400; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.qa-fold-b { padding: 2px 14px 14px; }
.qa-trace { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; margin-top: 8px;
  background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.qa-trace[data-error="true"] { border-color: rgba(214, 69, 69, .5); }
.qa-trace[data-kind="text"] { background: transparent; border-style: dashed; }
.qa-trace-h { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 11px;
  border: none; background: var(--dsw-alias-bg-layer-2); color: inherit; font: inherit;
  font-size: 12px; text-align: left; cursor: pointer; }
.qa-trace-h:hover { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); }
.qa-trace-caret { width: 10px; flex: 0 0 auto; color: var(--dsw-alias-label-secondary); font-size: 10px; }
.qa-trace-prev { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dsw-alias-label-secondary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.qa-trace-name { flex: 0 0 auto; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.qa-trace-b { padding: 8px 11px 11px; }
.qa-trace-k { font-size: 11px; color: var(--dsw-alias-label-secondary); margin: 4px 0 3px; }
.qa-trace-code { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2);
  font: 11.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap;
  word-break: break-word; max-height: 240px; overflow: auto; }
.qa-trace-code.soft { background: transparent; max-height: 320px; border: 1px dashed var(--dsw-alias-border-l1); }
.qa-trace-text { font-size: 12.5px; line-height: 1.7; white-space: pre-wrap; }
.qa-hint { font-size: 11.5px; color: var(--dsw-alias-label-secondary); margin-left: 4px; }
.qa-head { display: flex; align-items: flex-start; gap: 14px; margin-bottom: 16px; }
.qa-title { margin: 0; font-size: 19px; font-weight: 600; letter-spacing: -.2px; }
.qa-sub { margin: 3px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12.5px; }
.qa-head-right { margin-left: auto; display: flex; gap: 8px; align-items: center; }
.qa-tabs { display: flex; gap: 4px; padding: 3px; margin-bottom: 16px;
  border-radius: 10px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08)); width: max-content; }
.qa-tab { padding: 6px 14px; border: none; border-radius: 8px; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; cursor: pointer; }
.qa-tab[data-on="true"] { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px rgba(0,0,0,.12); font-weight: 600; }
.qa-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(196px, 1fr)); gap: 10px; }
.qa-card { padding: 13px 15px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1); }
.qa-card-k { color: var(--dsw-alias-label-secondary); font-size: 11.5px; letter-spacing: .04em; text-transform: uppercase; }
.qa-card-v { margin-top: 6px; font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
.qa-card-x { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qa-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-secondary); }
.qa-dot[data-tone="ok"] { background: #2ea043; }
.qa-dot[data-tone="warn"] { background: #d29922; }
.qa-dot[data-tone="bad"] { background: #cf222e; }
.qa-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
.qa-btn { padding: 7px 15px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit;
  font-size: 13px; cursor: pointer; }
.qa-btn:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); }
.qa-btn:disabled { opacity: .45; cursor: default; }
.qa-btn[data-primary="true"] { background: var(--dsw-alias-brand-primary, #4d6bfe); color: #fff; border-color: transparent; }
.qa-btn[data-danger="true"] { color: #cf222e; }
.qa-note { margin-top: 14px; padding: 10px 13px; border-radius: 10px; font-size: 12.5px; line-height: 1.55;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.qa-note[data-tone="warn"] { border-color: rgba(210,153,34,.45); background: rgba(210,153,34,.10); }
.qa-note[data-tone="bad"] { border-color: rgba(207,34,46,.45); background: rgba(207,34,46,.10); }
.qa-note[data-tone="ok"] { border-color: rgba(46,160,67,.4); background: rgba(46,160,67,.10); }
.qa-log { margin-top: 10px; max-height: 260px; overflow: auto; overscroll-behavior: contain;
  padding: 10px 12px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); font: 11.5px/1.65 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap; word-break: break-all; color: var(--dsw-alias-label-secondary); }
.qa-log b { color: var(--dsw-alias-label-primary); font-weight: 600; }
.qa-sec { margin-top: 22px; }
.qa-sec-t { font-size: 13.5px; font-weight: 600; margin-bottom: 8px; }
.qa-field { display: grid; gap: 5px; margin-bottom: 14px; }
.qa-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }

.qa-input, .qa-area { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.qa-area { min-height: 74px; resize: vertical; font: 12px/1.6 ui-monospace, Menlo, monospace; }
.qa-input:focus, .qa-area:focus { outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe); outline-offset: 1px; }
.qa-two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.qa-ev { display: flex; gap: 10px; padding: 7px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12.5px; }
.qa-ev-t { flex: none; width: 118px; color: var(--dsw-alias-label-secondary); }
.qa-ev-b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qa-tag { display: inline-block; padding: 1px 7px; margin: 0 4px 4px 0; border-radius: 999px; font-size: 11.5px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.qa-tabs { max-width: 100%; overflow-x: auto; scrollbar-width: thin; }
.qa-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 12px 0 10px; }
.qa-bar .qa-input { width: auto; min-width: 160px; flex: 1; }
.qa-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.qa-table th { text-align: left; font-weight: 600; color: var(--dsw-alias-label-secondary);
  font-size: 11.5px; padding: 6px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); white-space: nowrap; }
.qa-table td { padding: 7px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); vertical-align: top;
  max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qa-table tr[data-pick="true"] td { background: var(--dsw-alias-bg-layer-2); }
.qa-table tbody tr:hover td { background: var(--dsw-alias-bg-layer-2); }
.qa-list { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; overflow: hidden; }
.qa-list-item { display: flex; gap: 10px; align-items: center; padding: 9px 12px; font-size: 12.5px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); cursor: pointer; }
.qa-list-item:last-child { border-bottom: none; }
.qa-list-item[data-on="true"] { background: var(--dsw-alias-bg-layer-2); }
.qa-list-item:hover { background: var(--dsw-alias-bg-layer-2); }
.qa-list-main { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qa-kv { display: grid; grid-template-columns: 128px 1fr; gap: 5px 12px; font-size: 12.5px; }
.qa-kv-k { color: var(--dsw-alias-label-secondary); }
.qa-kv-v { min-width: 0; overflow-wrap: anywhere; }
.qa-barline { display: flex; align-items: center; gap: 8px; font-size: 12px; margin: 4px 0; }
.qa-barline-t { width: 118px; flex: none; color: var(--dsw-alias-label-secondary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qa-barline-track { flex: 1; height: 6px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }
.qa-barline-v { min-width: 64px; text-align: right; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary); }
.qa-barline-fill { display: block; height: 6px; border-radius: 3px; background: var(--dsw-alias-brand-primary, #4d6bfe); }
.qa-mono { font: 11.5px/1.6 ui-monospace, Menlo, monospace; color: var(--dsw-alias-label-secondary); }
.qa-select { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.qa-select:focus { outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe); outline-offset: 1px; }
.qa-hint2 { font-size: 11.5px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
.qa-pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11.5px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.qa-pill[data-tone="ok"] { background: rgba(46, 160, 67, .14); color: #2ea043; }
.qa-pill[data-tone="warn"] { background: rgba(210, 153, 34, .16); color: #b08800; }
.qa-pill[data-tone="bad"] { background: rgba(207, 34, 46, .14); color: #cf222e; }
.qa-pill[data-tone="brand"] { background: rgba(77, 107, 254, .14); color: var(--dsw-alias-brand-primary, #4d6bfe); }
.qa-switch { width: 38px; height: 21px; flex: none; padding: 0; position: relative; cursor: pointer;
  border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.qa-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 15px; height: 15px;
  border-radius: 50%; background: var(--dsw-alias-label-secondary); transition: left .15s ease; }
.qa-switch[aria-pressed="true"] { background: rgba(77, 107, 254, .25); border-color: transparent; }
.qa-switch[aria-pressed="true"]::after { left: 20px; background: var(--dsw-alias-brand-primary, #4d6bfe); }
.qa-mini { padding: 3px 9px; border-radius: 7px; font: inherit; font-size: 11.5px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: inherit; }
.qa-mini:hover { border-color: var(--dsw-alias-border-l2); }
.qa-mini[data-danger="true"] { color: #cf222e; }
.qa-skill { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; margin-bottom: 9px;
  padding: 11px 13px; background: var(--dsw-alias-bg-layer-1); }
.qa-skill[data-off="true"] { opacity: .74; }
.qa-skill-h { display: flex; align-items: center; gap: 8px; }
.qa-skill-n { font: inherit; font-size: 13px; font-weight: 600; padding: 0; border: none;
  background: transparent; color: inherit; text-align: left; cursor: pointer; }
.qa-skill-v { font: 11.5px ui-monospace, Menlo, monospace; color: var(--dsw-alias-label-secondary); }
.qa-skill-d { margin: 5px 0 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary); }
.qa-skill-x { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 8px; }
.qa-skill-body { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }
.qa-prov { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; margin-bottom: 10px;
  padding: 12px 14px; background: var(--dsw-alias-bg-layer-1); }
.qa-prov-h { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.qa-chips { display: flex; gap: 6px; flex-wrap: wrap; }
.qa-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 8px;
  font: 11.5px ui-monospace, Menlo, monospace; background: var(--dsw-alias-bg-layer-2); }
.qa-chip button { border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font-size: 12px; line-height: 1; padding: 0; }
.qa-chip button:hover { color: #cf222e; }
.qa-inline { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px; }
.qa-inline .qa-input { flex: 1 1 200px; width: auto; }
.qa-count { font-variant-numeric: tabular-nums; }
`

    /* ── transport ─────────────────────────────────────────────────────── */

    async function getState() {
      const response = await fetch(BASE + '/state', { cache: 'no-store' })
      return response.json()
    }

    async function post(path, body, timeoutMs) {
      /* /start can legitimately take up to ~90 s while the core boots; without a
         deadline the button just spins forever when it fails. */
      const abort = typeof AbortController === 'function' ? new AbortController() : null
      const timer = abort === null ? null : setTimeout(() => abort.abort(), timeoutMs ?? 100000)
      try {
        const response = await fetch(BASE + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
          signal: abort === null ? undefined : abort.signal,
        })
        const payload = await response.json().catch(() => ({ ok: false, error: '响应不是 JSON' }))
        return payload
      } catch (failure) {
        if (failure?.name === 'AbortError') return { ok: false, error: '请求超时（100 秒），核心可能还在启动，稍后刷新看看' }
        throw failure
      } finally {
        if (timer !== null) clearTimeout(timer)
      }
    }

    /** Call one of the core's own endpoints through the relay. */
    async function call(path, method, body, options) {
      const request = { path, method: method ?? 'GET', body }
      if (options?.confirm === true) request.confirm = true
      const payload = await post('/call', request)
      if (!payload.ok) {
        throw new Error(payload.error ?? payload.data?.error ?? `HTTP ${payload.status ?? '?'}`)
      }
      return payload.data
    }

    /* ── shared state hook ─────────────────────────────────────────────── */

    function useHostState(intervalMs) {
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState('')

      const reload = useCallback(async () => {
        try {
          const next = await getState()
          setState(next)
          setError(next?.ok === false ? String(next.error ?? '状态读取失败') : '')
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }, [])

      useEffect(() => {
        let alive = true
        const tick = () => {
          if (!alive) return
          void reload()
        }
        tick()
        const timer = window.setInterval(tick, intervalMs ?? 2500)
        return () => {
          alive = false
          window.clearInterval(timer)
        }
      }, [reload, intervalMs])

      const run = useCallback(
        async (label, task) => {
          setBusy(label)
          setError('')
          try {
            await task()
          } catch (failure) {
            setError(String(failure?.message ?? failure))
          } finally {
            setBusy('')
            await reload()
          }
        },
        [reload],
      )

      return { state, error, busy, reload, run, setError }
    }

    /* ── view helpers ──────────────────────────────────────────────────── */

    function dotTone(state) {
      if (state === null) return 'idle'
      return { ready: 'ok', starting: 'warn', snowluma: 'warn', onebot: 'warn', failed: 'bad' }[state.phase] ?? 'idle'
    }

    function StatusCards({ state, t }) {
      const status = state?.status ?? {}
      const onebot = status.onebot ?? {}
      const snowluma = status.snowluma ?? {}
      const qq = status.qqPortable ?? {}
      return h(
        'div',
        { className: 'qa-grid' },
        h(
          'div',
          { className: 'qa-card' },
          h('div', { className: 'qa-card-k' }, t('core')),
          h(
            'div',
            { className: 'qa-card-v' },
            h('span', { className: 'qa-dot', 'data-tone': dotTone(state) }),
            t('state.' + (state?.phase ?? 'stopped')),
          ),
          h(
            'div',
            { className: 'qa-card-x' },
            state?.port ? `${t('port')} ${state.port}` + (state?.pid ? ` · ${t('pid')} ${state.pid}` : '') : '',
          ),
        ),
        h(
          'div',
          { className: 'qa-card' },
          h('div', { className: 'qa-card-k' }, t('onebot')),
          h(
            'div',
            { className: 'qa-card-v' },
            h('span', { className: 'qa-dot', 'data-tone': onebot.connected === true ? 'ok' : 'idle' }),
            onebot.connected === true ? t('on') : t('off'),
          ),
          h('div', { className: 'qa-card-x' }, onebot.self ? `${onebot.self.nickname ?? ''} (${onebot.self.userId ?? ''})` : ''),
        ),
        h(
          'div',
          { className: 'qa-card' },
          h('div', { className: 'qa-card-k' }, t('snowluma')),
          h(
            'div',
            { className: 'qa-card-v' },
            h('span', { className: 'qa-dot', 'data-tone': snowluma.running === true ? 'ok' : 'idle' }),
            snowluma.running === true ? t('on') : t('off'),
          ),
          h('div', { className: 'qa-card-x' }, snowluma.webuiUrl ?? snowluma.dir ?? ''),
        ),
        h(
          'div',
          { className: 'qa-card' },
          h('div', { className: 'qa-card-k' }, t('qq')),
          h(
            'div',
            { className: 'qa-card-v' },
            h('span', { className: 'qa-dot', 'data-tone': qq.running === true ? 'ok' : 'idle' }),
            qq.running === true ? t('on') : t('off'),
          ),
          h('div', { className: 'qa-card-x' }, qq.pid ? `${t('pid')} ${qq.pid}` : ''),
        ),
      )
    }

    function LogTail({ logs, t }) {
      const rows = Array.isArray(logs) ? logs.slice(-40) : []
      useEffect(() => {
        const box = typeof document === 'undefined' ? null : document.getElementById(LOG_ID)
        if (box !== null && box !== undefined) box.scrollTop = box.scrollHeight
      }, [rows.length])
      return h('div', { className: 'qa-sec' },
        h('div', { className: 'qa-sec-t' }, t('logs')),
        rows.length === 0
          ? h('div', { className: 'qa-note' }, t('noLogs'))
          : h(
              'div',
              { className: 'qa-log', id: LOG_ID },
              rows.map((row, index) =>
                h('div', { key: index }, h('b', null, `[${row.source}] `), row.line),
              ),
            ),
      )
    }

    /* ── tabs ──────────────────────────────────────────────────────────── */

    function UsageCards({ data, t }) {
      const totals = data?.totals ?? {}
      return h('div', { className: 'qa-stat-row' },
        Stat({ label: t('cost'), value: yuan(totals.cost), hint: `${t('runs')} ${totals.runs ?? 0} · ${t('searches')} ${data?.searchCount ?? 0}` }),
        Stat({ label: t('tokens'), value: big(totals.totalTokens), hint: `${t('inOut')} ${big(totals.promptTokens)} / ${big(totals.completionTokens)}` }),
        Stat({ label: t('cacheHit'), value: `${Math.round(Number(totals.cacheHitRate ?? 0) * 100)}%`, hint: big(totals.cachedTokens) }),
        Stat({ label: '调用', value: String(totals.exactCalls ?? totals.runs ?? 0), hint: `缓存命中 ${big(totals.cachedTokens)}` }))
    }

    function UsagePanel({ t }) {
      const usage = useApi('/api/usage/stats?range=7')
      const data = usage.data ?? {}
      const days = firstArray(data, 'days')
      const models = firstArray(data, 'models')
      return h(Pane, { title: t('usageTitle'), note: t('usageNote') },
        usage.loading && days.length === 0 ? h('div', { className: 'qa-note' }, t('loading')) : null,
        usage.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, usage.error) : null,
        UsageCards({ data, t }),
        days.length > 0
          ? h('div', { style: { marginTop: 12 } },
              h('div', { className: 'qa-sec-t' }, t('byDay')),
              MiniTable({
                empty: t('empty'),
                columns: [
                  { k: 'day', label: '日期', fmt: (row) => String(row.day ?? '') },
                  { k: 'runs', label: '调用', fmt: (row) => String(row.runs ?? 0) },
                  { k: 'totalTokens', label: '令牌', fmt: (row) => big(row.totalTokens) },
                  { k: 'cacheHitRate', label: '命中率', fmt: (row) => `${Math.round(Number(row.cacheHitRate ?? 0) * 100)}%` },
                  { k: 'cost', label: '成本', fmt: (row) => yuan(row.cost) },
                ],
                rows: days,
              }))
          : null)
    }

    /* ── usage ─────────────────────────────────────────────────────────── */

    function UsagePage({ host, t }) {
      const [range, setRange] = useState('7')
      const usage = useApi(`/api/usage/stats?range=${range}`)
      const data = usage.data ?? {}
      const days = firstArray(data, 'days')
      const models = firstArray(data, 'models')
      const chats = firstArray(data, 'chats')
      const spans = [['1', '今日'], ['7', '近 7 天'], ['30', '近 30 天'], ['90', '全部']]
      return h('div', null,
        h('div', { className: 'qa-bar' },
          spans.map(([value, label]) => h('button', {
            key: value, type: 'button', className: 'qa-btn',
            'data-primary': range === value ? 'true' : 'false',
            onClick: () => setRange(value),
          }, label)),
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void usage.reload() }, t('refresh')),
          h('span', { className: 'qa-tag' }, String(data.rangeLabel ?? ''))),
        usage.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, usage.error) : null,
        usage.loading && days.length === 0 ? h('div', { className: 'qa-note' }, t('loading')) : null,
        UsageCards({ data, t }),
        h(Pane, { title: t('byDay') },
          MiniTable({
            rows: days, empty: t('empty'),
            columns: [
              { k: 'day', label: '日期', fmt: (row) => String(row.day ?? '') },
              { k: 'runs', label: '调用', fmt: (row) => String(row.runs ?? 0) },
              { k: 'promptTokens', label: '输入', fmt: (row) => big(row.promptTokens) },
              { k: 'completionTokens', label: '输出', fmt: (row) => big(row.completionTokens) },
              { k: 'cachedTokens', label: '缓存命中', fmt: (row) => big(row.cachedTokens) },
              { k: 'cacheHitRate', label: '命中', fmt: (row) => `${Math.round(Number(row.cacheHitRate ?? 0) * 100)}%` },
              { k: 'cost', label: '成本', fmt: (row) => yuan(row.cost) },
            ],
          })),
        h(Pane, { title: t('byModel') },
          MiniTable({
            rows: models, empty: t('empty'),
            columns: [
              { k: 'model', label: '模型', fmt: (row) => String(row.model ?? row.key ?? '') },
              { k: 'runs', label: '调用', fmt: (row) => String(row.runs ?? 0) },
              { k: 'totalTokens', label: '令牌', fmt: (row) => big(row.totalTokens) },
              { k: 'cacheHitRate', label: '命中', fmt: (row) => `${Math.round(Number(row.cacheHitRate ?? 0) * 100)}%` },
              { k: 'cost', label: '成本', fmt: (row) => yuan(row.cost) },
            ],
          })),
        h(Pane, { title: '按会话' },
          MiniTable({
            rows: chats, empty: t('empty'),
            columns: [
              { k: 'key', label: '会话', fmt: (row) => String(row.key ?? '') },
              { k: 'runs', label: '调用', fmt: (row) => String(row.runs ?? 0) },
              { k: 'totalTokens', label: '令牌', fmt: (row) => big(row.totalTokens) },
              { k: 'cacheHitRate', label: '命中', fmt: (row) => `${Math.round(Number(row.cacheHitRate ?? 0) * 100)}%` },
              { k: 'cost', label: '成本', fmt: (row) => yuan(row.cost) },
            ],
          })),
      )
    }

    /* The shell's own browser tab service (the Ctrl+T one). Captured from the
     *  client context because it is not a hard dependency of this plugin. */
    const SHELL = { sidebarRight: null }

    function shellBrowser() {
      const right = SHELL.sidebarRight
      if (!right || typeof right.openTab !== 'function') return null
      return right
    }

    /** Open a URL in the shell's docked browser tab. False when unavailable so
     *  the caller can fall back to a plain window. */
    function openShellBrowser(rawUrl) {
      const url = String(rawUrl || '').trim()
      if (url === '') return false
      const right = shellBrowser()
      if (!right) return false
      try {
        right.openTab('browser', { params: { url } })
        return true
      } catch {
        return false
      }
    }

    /** Open a page the way the shell does: docked browser tab first, plain
     *  window when the shell has no browser service. */
    function openUrlInBrowser(rawUrl) {
      const url = String(rawUrl || '').trim()
      if (url === '') return
      if (openShellBrowser(url)) return
      window.open(url, '_blank', 'noopener,noreferrer')
    }

    /** SnowLuma's own web UI. The core reports it as `status.snowluma.webuiUrl`
     *  (the plugin forwards that object verbatim), so read it there first and
     *  only then fall back to the well-known ports. Nothing to open while the
     *  gateway is down, so keep the button disabled in that case. */
    function snowlumaPage(state) {
      const status = state?.status ?? {}
      const info = status.snowluma ?? state?.snowluma ?? null
      if (info === null || info.running !== true) return ''
      const direct = info.webuiUrl || info.webui || info.httpUrl || info.url
      if (typeof direct === 'string' && direct !== '') return direct
      const port = Number(info.httpPort ?? info.webuiPort ?? info.port ?? 0)
      return Number.isFinite(port) && port > 0 ? `http://127.0.0.1:${port}/` : 'http://127.0.0.1:3000/'
    }

    function Overview({ host, t }) {
      const { state, run, busy } = host
      const running = state?.running === true
      return h(
        'div',
        null,
        h(StatusCards, { state, t }),
        h(
          'div',
          { className: 'qa-row' },
          h(
            'button',
            {
              type: 'button',
              className: 'qa-btn',
              'data-primary': 'true',
              disabled: running || busy !== '' || state?.installed === false,
              onClick: () => run('start', async () => {
                const result = await post('/start', { force: false })
                if (!result.ok) throw new Error(result.error ?? '启动失败')
              }),
            },
            t('start'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'qa-btn',
              'data-danger': 'true',
              disabled: !running || busy !== '',
              onClick: () => run('stop', async () => {
                const result = await post('/stop', {})
                if (!result.ok) throw new Error(result.error ?? '停止失败')
              }),
            },
            t('stop'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'qa-btn',
              disabled: !running || busy !== '',
              onClick: () => run('pause', () => call('/api/pause', 'POST', { paused: state?.status?.paused !== true })),
            },
            state?.status?.paused === true ? t('resume') : t('pause'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'qa-btn',
              disabled: !running || busy !== '',
              onClick: () => run('qq', () => call('/api/qq-portable/launch', 'POST', {})),
            },
            t('launchQQ'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'qa-btn',
              disabled: !running || busy !== '',
              onClick: () => run('snow', () => call('/api/snowluma/launch', 'POST', {})),
            },
            t('launchSnow'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'qa-btn',
              disabled: state?.port === null || state?.port === undefined,
              onClick: () => openUrlInBrowser(`http://127.0.0.1:${state.port}/`),
            },
            t('openConsole'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'qa-btn',
              disabled: snowlumaPage(state) === '',
              title: snowlumaPage(state) === '' ? t('snowlumaOff') : snowlumaPage(state),
              onClick: () => openUrlInBrowser(snowlumaPage(state)),
            },
            t('openSnowluma'),
          ),
        ),
        state?.conflict?.surfcore === true ? h('div', { className: 'qa-note', 'data-tone': 'warn' }, t('conflict')) : null,
        state?.conflict?.surfcore === true && !running
          ? h('div', { className: 'qa-row' },
              h('button', {
                type: 'button',
                className: 'qa-btn',
                'data-danger': 'true',
                disabled: busy !== '',
                onClick: () => run('start-force', async () => {
                  const result = await post('/start', { force: true })
                  if (!result.ok) throw new Error(result.error ?? t('startFailed'))
                }),
              }, t('forceStart')))
          : null,
        state?.external === true ? h('div', { className: 'qa-note' }, t('external')) : null,
        state?.installed === false ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, t('notInstalled')) : null,
        h('div', { className: 'qa-row' }, h('span', { className: 'qa-tag' }, `${t('version')} ${state?.version || ''}`),
          h('span', { className: 'qa-tag' }, `${t('dataDir')} ${state?.dataDir ?? ''}`)),
        state?.lastError ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, state.lastError) : null,
        h(UsagePanel, { t }),
        h(LogTail, { logs: state?.logs, t }),
      )
    }

    function Watch({ host, t }) {
      const { state } = host
      const [events, setEvents] = useState([])
      const [groups, setGroups] = useState(null)
      const [friends, setFriends] = useState(null)
      const [note, setNote] = useState('')
      const port = state?.port ?? null

      useEffect(() => {
        if (port === null) return undefined
        const source = new EventSource(BASE + '/events')
        const names = ['status', 'onebot-status', 'snowluma-status', 'qq-portable-status', 'chat-update', 'session-start', 'session-update', 'session-end', 'feedback', 'memory-update']
        const onEvent = (event) => {
          setEvents((previous) => [
            { at: Date.now(), type: event.type, data: event.data },
            ...previous,
          ].slice(0, 80))
        }
        for (const name of names) source.addEventListener(name, onEvent)
        source.addEventListener('message', onEvent)
        source.onerror = () => setNote('事件流断开，正在重连…')
        return () => source.close()
      }, [port])

      const load = useCallback(async () => {
        setNote('')
        try {
          setGroups(await call('/api/onebot/groups'))
        } catch (failure) {
          setGroups({ error: String(failure?.message ?? failure) })
        }
        try {
          setFriends(await call('/api/onebot/friends'))
        } catch (failure) {
          setFriends({ error: String(failure?.message ?? failure) })
        }
      }, [])

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'qa-row' },
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void load() }, t('groups')),
          h('button', { type: 'button', className: 'qa-btn', onClick: () => setEvents([]) }, t('refresh')),
        ),
        note ? h('div', { className: 'qa-note' }, note) : null,
        h('div', { className: 'qa-sec' }, h('div', { className: 'qa-sec-t' }, `${t('groups')} / ${t('friends')}`),
          h('div', { className: 'qa-grid' },
            h('div', { className: 'qa-card' },
              h('div', { className: 'qa-card-k' }, t('groups')),
              h('div', { className: 'qa-card-v' }, String(Array.isArray(groups?.groups ?? groups) ? (groups?.groups ?? groups).length : ''))),
            h('div', { className: 'qa-card' },
              h('div', { className: 'qa-card-k' }, t('friends')),
              h('div', { className: 'qa-card-v' }, String(Array.isArray(friends?.friends ?? friends) ? (friends?.friends ?? friends).length : ''))),
            h('div', { className: 'qa-card' },
              h('div', { className: 'qa-card-k' }, t('usage')),
              h('div', { className: 'qa-card-v' }, state?.status?.cost ? `¥${state.status.cost}` : '')),
          )),
        h('div', { className: 'qa-sec' }, h('div', { className: 'qa-sec-t' }, t('events')),
          events.length === 0
            ? h('div', { className: 'qa-note' }, t('waitEvents'))
            : h('div', null, events.map((event, index) =>
                h('div', { className: 'qa-ev', key: index + ':' + event.at },
                  h('span', { className: 'qa-ev-t' }, `${new Date(event.at).toLocaleTimeString()} ${event.type}`),
                  h('span', { className: 'qa-ev-b' }, String(event.data ?? '').slice(0, 240)),
                ),
              ))),
      )
    }

    function Config({ host, t }) {
      const { state } = host
      const [form, setForm] = useState(null)
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)
      const [open, setOpen] = useState('allow')

      const load = useCallback(async () => {
        setNote('')
        try {
          const config = await call('/api/config')
          setForm({
            private: (config?.allow?.private ?? []).join('\n'),
            groups: (config?.allow?.groups ?? []).join('\n'),
            denyGroups: (config?.deny?.groups ?? []).join('\n'),
            botName: config?.persona?.botName ?? '',
            nickname: config?.persona?.selfNickname ?? '',
            proactive: config?.proactive?.enabled === true,
            minGap: String(config?.send?.minGapMs ?? ''),
            maxGap: String(config?.send?.maxGapMs ?? ''),
          })
        } catch (failure) {
          setNote(`${t('configLoad')} ${String(failure?.message ?? failure)}`)
        }
      }, [t])

      useEffect(() => {
        if (state?.running === true) void load()
      }, [state?.running, load])

      const lines = (value) => String(value ?? '').split('\n').map((item) => item.trim()).filter((item) => item !== '')

      const save = async () => {
        setBusy(true)
        setNote('')
        try {
          const patch = {
            allow: { private: lines(form.private), groups: lines(form.groups) },
            deny: { groups: lines(form.denyGroups) },
            persona: { botName: form.botName, selfNickname: form.nickname },
            proactive: { enabled: form.proactive },
            send: {
              minGapMs: Number(form.minGap) || 0,
              maxGapMs: Number(form.maxGap) || 0,
            },
          }
          await call('/api/config', 'POST', patch)
          setNote(t('saved'))
          await load()
        } catch (failure) {
          setNote(`${t('saveFail')}{String(failure?.message ?? failure)}`)
        } finally {
          setBusy(false)
        }
      }

      if (state?.running !== true) return h('div', { className: 'qa-note' }, t('configLoad'))
      if (form === null) return h('div', { className: 'qa-note' }, t('configLoad'))

      const field = (label, key, area, hint) =>
        h('div', { className: 'qa-field' },
          h('label', { className: 'qa-label' }, label),
          area
            ? h('textarea', { className: 'qa-area', value: form[key], onChange: (event) => setForm({ ...form, [key]: event.target.value }), placeholder: hint ?? '' })
            : h('input', { className: 'qa-input', value: form[key], onChange: (event) => setForm({ ...form, [key]: event.target.value }) }),
        )

      const toggle = (key) => setOpen(open === key ? '' : key)
      return h('div', null,
        h('div', { className: 'qa-row', style: { marginTop: 0 } },
          h('button', { type: 'button', className: 'qa-btn', 'data-primary': 'true', disabled: busy, onClick: () => void save() }, t('save')),
          h('button', { type: 'button', className: 'qa-btn', disabled: busy, onClick: () => void load() }, t('refresh'))),
        note ? h('div', { className: 'qa-note' }, note) : null,
        Fold({
          title: '白名单与黑名单', note: `${lines(form.private).length} 私聊 · ${lines(form.groups).length} 群`,
          open: open === 'allow', onToggle: () => toggle('allow'),
          children: h('div', null,
            h('div', { className: 'qa-two' },
              field(t('allowPrivate'), 'private', true, t('onePerLine')),
              field(t('allowGroups'), 'groups', true, t('onePerLine'))),
            field(t('denyGroups'), 'denyGroups', true, t('onePerLine'))),
        }),
        Fold({
          title: '发送节奏', note: `${form.minGap || '?'} / ${form.maxGap || '?'} ms`,
          open: open === 'send', onToggle: () => toggle('send'),
          children: h('div', { className: 'qa-two' },
            field(t('sendGap') + ' min', 'minGap', false),
            field(t('sendGap') + ' max', 'maxGap', false)),
        }),
        Fold({
          title: '人设', note: form.botName || '未命名',
          open: open === 'persona', onToggle: () => toggle('persona'),
          children: h('div', { className: 'qa-two' },
            field(t('personaName'), 'botName', false),
            field(t('personaNick'), 'nickname', false)),
        }),
        Fold({
          title: '主动发言', note: form.proactive ? t('on') : t('off'),
          open: open === 'proactive', onToggle: () => toggle('proactive'),
          children: h('div', { className: 'qa-field' },
            h('label', { className: 'qa-label' }, t('proactive')),
            h('button', {
              type: 'button',
              className: 'qa-btn',
              onClick: () => setForm({ ...form, proactive: !form.proactive }),
            }, form.proactive ? t('on') : t('off'))),
        }),
      )
    }

    function Tests({ host, t }) {
      const { state } = host
      const [result, setResult] = useState('')
      const [busy, setBusy] = useState('')

      const go = async (label, path, method) => {
        setBusy(label)
        setResult('')
        try {
          const data = await call(path, method ?? 'GET')
          setResult(JSON.stringify(data, null, 2).slice(0, 6000))
        } catch (failure) {
          setResult(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }

      const disabled = state?.running !== true
      return h('div', null,
        h('div', { className: 'qa-row' },
          h('button', { type: 'button', className: 'qa-btn', disabled: disabled || busy !== '', onClick: () => void go('providers', '/api/providers/test-all', 'POST') }, t('testProvider')),
          h('button', { type: 'button', className: 'qa-btn', disabled: disabled || busy !== '', onClick: () => void go('api', '/api/test/api', 'POST') }, t('testApi')),
          h('button', { type: 'button', className: 'qa-btn', disabled: disabled || busy !== '', onClick: () => void go('skills', '/api/skills/capabilities') }, t('skillsCaps')),
          h('button', { type: 'button', className: 'qa-btn', disabled: disabled || busy !== '', onClick: () => void go('update', '/api/update-check') }, t('checkUpdate')),
        ),
        busy ? h('div', { className: 'qa-note' }, `${busy}…`) : null,
        result ? h('div', { className: 'qa-log' }, result) : null,
      )
    }

    /* ── generic data views ────────────────────────────────────────────── */

    function firstArray(value, ...keys) {
      if (Array.isArray(value)) return value
      if (value !== null && typeof value === 'object') {
        for (const key of keys) if (Array.isArray(value[key])) return value[key]
        for (const key of Object.keys(value)) if (Array.isArray(value[key])) return value[key]
      }
      return []
    }

    function cell(value) {
      if (value === null || value === undefined) return ''
      if (typeof value === 'boolean') return value ? '是' : '否'
      if (typeof value === 'object') {
        if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.length}]`
        return JSON.stringify(value).slice(0, 80)
      }
      const text = String(value)
      if (/^\d{13}$/.test(text)) return new Date(Number(text)).toLocaleString()
      return text.length > 96 ? text.slice(0, 96) + '…' : text
    }

    function AutoTable({ rows, prefer, t, onPick, picked }) {
      if (!rows || rows.length === 0) return h('div', { className: 'qa-note' }, t('empty'))
      const union = []
      for (const row of rows.slice(0, 8)) {
        if (row === null || typeof row !== 'object') continue
        for (const key of Object.keys(row)) if (!union.includes(key)) union.push(key)
      }
      const ordered = []
      for (const key of prefer ?? []) if (union.includes(key)) ordered.push(key)
      for (const key of union) if (ordered.length < 6 && !ordered.includes(key)) ordered.push(key)
      const columns = ordered.slice(0, 6)
      return h('table', { className: 'qa-table' },
        h('thead', null, h('tr', null, columns.map((key) => h('th', { key }, key)))),
        h('tbody', null, rows.slice(0, 200).map((row, index) =>
          h('tr', {
            key: index,
            'data-pick': picked !== undefined && picked === index ? 'true' : 'false',
            style: onPick ? { cursor: 'pointer' } : undefined,
            onClick: onPick ? () => onPick(row, index) : undefined,
          }, columns.map((key) => h('td', { key, title: cell(row?.[key]) }, cell(row?.[key])))))),
      )
    }

    function AutoKv({ value }) {
      if (value === null || typeof value !== 'object') {
        return h('div', { className: 'qa-mono' }, String(value ?? ''))
      }
      const entries = Object.entries(value).filter(([, item]) => typeof item !== 'object').slice(0, 40)
      if (entries.length === 0) return h('pre', { className: 'qa-log' }, JSON.stringify(value, null, 2).slice(0, 6000))
      return h('div', { className: 'qa-kv' }, entries.map(([key, item]) =>
        h('div', { key, style: { display: 'contents' } },
          h('div', { className: 'qa-kv-k' }, key),
          h('div', { className: 'qa-kv-v' }, cell(item)))))
    }

    function useApi(path) {
      /* Test hook: qa-client-test.mjs seeds real payloads so every tab can be
         rendered with data. Never defined in the app. */
      const seeded = typeof window !== 'undefined' && window.__QQAGENT_TEST__ === true && window.__QQAGENT_TEST_DATA__
        ? window.__QQAGENT_TEST_DATA__[path]
        : undefined
      const [data, setData] = useState(seeded === undefined ? null : seeded)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(seeded === undefined)
      const load = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          setData(await call(path, 'GET'))
        } catch (failure) {
          setError(String(failure?.message ?? failure))
          setData(null)
        } finally {
          setLoading(false)
        }
      }, [path])
      useEffect(() => { void load() }, [load])
      return { data, error, loading, reload: load, setData }
    }

    function Pane({ title, note, children }) {
      return h('div', { className: 'qa-sec' },
        title ? h('div', { className: 'qa-sec-t' }, title) : null,
        note ? h('div', { className: 'qa-sub', style: { margin: '0 0 8px' } }, note) : null,
        children)
    }

    /* ── formatting ────────────────────────────────────────────────────── */

    function yuan(value) {
      return `¥${Number(value ?? 0).toFixed(4)}`
    }

    function big(value) {
      const number = Number(value ?? 0)
      if (number >= 1e8) return `${(number / 1e8).toFixed(2)}亿`
      if (number >= 1e4) return `${(number / 1e4).toFixed(2)}万`
      if (number >= 1e3) return `${(number / 1e3).toFixed(1)}k`
      return String(number)
    }

    function when(timestamp, withDate = true) {
      const number = Number(timestamp)
      if (!Number.isFinite(number) || number <= 0) return ''
      const date = new Date(number)
      const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      if (!withDate) return time
      return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${time}`
    }

    function Stat({ label, value, hint }) {
      return h('div', { className: 'qa-stat' },
        h('div', { className: 'qa-stat-k' }, label),
        h('div', { className: 'qa-stat-v' }, value),
        hint ? h('div', { className: 'qa-stat-x' }, hint) : null)
    }

    function MiniTable({ columns, rows, empty }) {
      if (!rows || rows.length === 0) return h('div', { className: 'qa-note' }, empty ?? '')
      return h('table', { className: 'qa-table' },
        h('thead', null, h('tr', null, columns.map((column) => h('th', { key: column.k }, column.label)))),
        h('tbody', null, rows.map((row, index) =>
          h('tr', { key: index },
            columns.map((column) =>
              h('td', { key: column.k, title: column.title ? column.title(row) : undefined },
                column.fmt ? column.fmt(row) : cell(row?.[column.k])))))))
    }

    function Fold({ title, note, children, open, onToggle }) {
      return h('div', { className: 'qa-fold' },
        h('button', { type: 'button', className: 'qa-fold-h', onClick: onToggle },
          h('span', null, `${open ? '▾' : '▸'} ${title}`),
          note ? h('span', { className: 'qa-fold-n' }, note) : null),
        open ? h('div', { className: 'qa-fold-b' }, children) : null)
    }

    function MessageList({ messages, t }) {
      if (!messages || messages.length === 0) return h('div', { className: 'qa-note' }, t('empty'))
      return h('div', null, messages.map((message, index) =>
        h('div', { key: message.id ?? index, className: 'qa-msg', 'data-self': message.self === true ? 'true' : 'false' },
          h('div', { className: 'qa-msg-h', title: `${message.senderName ?? ''} ${when(message.ts)}` },
            `${message.self === true ? '我' : String(message.senderName ?? message.senderId ?? '?')} · ${when(message.ts, false)}`),
          h('div', { className: 'qa-msg-t' },
            String(message.text ?? ''),
            Array.isArray(message.media) && message.media.length > 0
              ? h('span', { className: 'qa-tag', style: { marginLeft: 6 } }, `媒体 ${message.media.length}`)
              : null))))
    }

    /* ── form primitives (persona / models / skills) ───────────────────── */

    function Labeled({ label, hint, children }) {
      return h('div', { className: 'qa-field' },
        h('span', { className: 'qa-label' }, label),
        children,
        hint ? h('div', { className: 'qa-hint2' }, hint) : null)
    }

    function TextBox({ value, onChange, placeholder, area, rows, mono }) {
      const style = area ? { minHeight: rows ? rows * 19 : 88 } : undefined
      if (area && mono === false) style.font = 'inherit'
      return h(area ? 'textarea' : 'input', {
        className: area ? 'qa-area' : 'qa-input',
        style,
        value: value ?? '',
        placeholder: placeholder ?? '',
        spellCheck: false,
        onChange: (event) => onChange(event.target.value),
      })
    }

    function NumberBox({ value, onChange, min, max, step }) {
      return h('input', {
        className: 'qa-input', type: 'number', value: value ?? '',
        min: min ?? undefined, max: max ?? undefined, step: step ?? 1,
        onChange: (event) => onChange(event.target.value === '' ? '' : Number(event.target.value)),
      })
    }

    function Pick({ value, onChange, options, placeholder }) {
      const list = [{ value: '', label: placeholder ?? '' }].concat(options ?? [])
      return h('select', {
        className: 'qa-select',
        value: value ?? '',
        onChange: (event) => onChange(event.target.value),
      }, list.map((option) => h('option', { key: option.value, value: option.value }, option.label)))
    }

    function Switch({ value, onChange, title }) {
      return h('button', {
        type: 'button', className: 'qa-switch', title, 'aria-pressed': value ? 'true' : 'false',
        onClick: () => onChange(!value),
      })
    }

    function Pill({ children, tone }) {
      return h('span', { className: 'qa-pill', 'data-tone': tone ?? 'default' }, children)
    }

    function Saved({ note, failure }) {
      if (failure) return h('div', { className: 'qa-note', 'data-tone': 'bad' }, failure)
      if (note) return h('div', { className: 'qa-note', 'data-tone': 'ok' }, note)
      return null
    }

    /** Settings form driven by a skill manifest's configSchema. */
    function SchemaForm({ schema, value, onChange }) {
      const entries = Object.entries(schema ?? {})
      if (entries.length === 0) return h('div', { className: 'qa-hint2' }, '这个技能没有可调项。')
      return h('div', null, entries.map(([key, field]) => {
        const type = String(field?.type ?? 'string')
        const label = String(field?.label ?? key)
        const hint = field?.description ? String(field.description) : ''
        const current = value?.[key]
        if (type === 'boolean') {
          return h('div', { key, className: 'qa-field', style: { gridAutoFlow: 'column', alignItems: 'center', gap: 10 } },
            h(Switch, { value: current === true, onChange: (next) => onChange(key, next), title: label }),
            h('div', null,
              h('div', { className: 'qa-label' }, label),
              hint ? h('div', { className: 'qa-hint2' }, hint) : null))
        }
        if (type === 'enum') {
          return h(Labeled, { key, label, hint },
            h(Pick, {
              value: String(current ?? field?.default ?? ''),
              onChange: (next) => onChange(key, next),
              options: (field?.values ?? []).map((item) => ({ value: String(item), label: String(item) })),
            }))
        }
        if (type === 'number') {
          return h(Labeled, { key, label, hint },
            h(NumberBox, {
              value: current === undefined ? '' : current,
              step: field?.step ?? 1,
              onChange: (next) => onChange(key, next),
            }))
        }
        return h(Labeled, { key, label, hint },
          h(TextBox, {
            value: current ?? '',
            area: field?.multiline === true,
            rows: 3,
            onChange: (next) => onChange(key, next),
          }))
      }))
    }

    /* ── sessions ──────────────────────────────────────────────────────── */

    /** A short one-line preview of a tool's arguments, for the collapsed row. */
    function previewOf(value) {
      if (value === undefined || value === null) return ''
      let text
      try {
        text = typeof value === 'string' ? value : JSON.stringify(value)
      } catch {
        text = String(value)
      }
      const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
      return flat.length > 72 ? flat.slice(0, 72) + '…' : flat
    }

    function TraceCard({ name, args, result, isError, text, t }) {
      const [open, setOpen] = useState(false)
      const isText = typeof text === 'string'
      const preview = isText ? previewOf(text) : previewOf(args)
      const body = []
      if (!isText && args !== undefined && args !== null) {
        body.push(h('div', { key: 'a-k', className: 'qa-trace-k' }, '入参'))
        body.push(h('pre', { key: 'a-v', className: 'qa-trace-code' },
          typeof args === 'string' ? args : JSON.stringify(args, null, 2).slice(0, 4000)))
      }
      if (!isText && result !== undefined && result !== null) {
        body.push(h('div', { key: 'r-k', className: 'qa-trace-k' }, '返回'))
        body.push(h('pre', { key: 'r-v', className: 'qa-trace-code' }, String(result).slice(0, 4000)))
      }
      if (isText) body.push(h('div', { key: 't-v', className: 'qa-trace-text' }, text.slice(0, 3000)))
      return h('div', { className: 'qa-trace', 'data-error': isError === true ? 'true' : 'false', 'data-kind': isText ? 'text' : 'tool' },
        h('button', {
          type: 'button',
          className: 'qa-trace-h',
          'aria-expanded': open ? 'true' : 'false',
          onClick: () => setOpen(!open),
        },
          h('span', { className: 'qa-trace-caret' }, open ? '▾' : '▸'),
          h('span', { className: 'qa-trace-name' }, String(name ?? '工具')),
          preview !== '' ? h('span', { className: 'qa-trace-prev' }, preview) : null,
          isText
            ? null
            : h('span', { className: 'qa-tag', 'data-tone': isError === true ? 'bad' : 'ok' }, isError === true ? '失败' : '成功'),
        ),
        open && body.length > 0 ? h('div', { className: 'qa-trace-b' }, body) : null,
      )
    }

    function TraceList({ detail, t }) {
      const messages = Array.isArray(detail?.messages) ? detail.messages : []
      const cards = []
      const counts = {}
      for (const message of messages) {
        if (message && message.toolCall) {
          const call = message.toolCall
          counts[call.name] = (counts[call.name] ?? 0) + 1
          cards.push(h(TraceCard, {
            key: `r-${cards.length}`, t,
            name: call.name, args: call.args, result: call.result, isError: call.isError === true,
          }))
          continue
        }
        if (Array.isArray(message?.tool_calls)) {
          for (const call of message.tool_calls) {
            const name = call?.function?.name ?? 'tool'
            counts[name] = (counts[name] ?? 0) + 1
            let parsed = call?.function?.arguments
            try { parsed = JSON.parse(String(call?.function?.arguments ?? '')) } catch { /* keep raw string */ }
            cards.push(h(TraceCard, { key: `c-${cards.length}`, t, name, args: parsed }))
          }
          continue
        }
        if (message?.role === 'assistant' && String(message?.content ?? '').trim() !== '') {
          cards.push(h(TraceCard, {
            key: `a-${cards.length}`, t, name: '模型思考', text: String(message.content),
          }))
        }
      }
      const names = Object.keys(counts)
      return h('div', null,
        names.length > 0
          ? h('div', { className: 'qa-bar', style: { marginTop: 0 } },
              h('span', { className: 'qa-tag' }, `工具 ${cards.length} 步`),
              names.map((name) => h('span', { key: name, className: 'qa-tag' }, `${name} ×${counts[name]}`)),
              h('span', { className: 'qa-hint' }, '点任意一步展开入参与返回'))
          : null,
        cards.length === 0 ? h('div', { className: 'qa-note' }, '这次运行没有工具调用记录') : cards,
      )
    }

    function SessionDetail({ row, t, onOpenMessages, messages }) {
      const detail = useApi(row?.id ? `/api/sessions/${encodeURIComponent(String(row.id))}` : '/api/sessions/x')
      const data = detail.data ?? {}
      const usage = row?.usage ?? {}
      const sent = Array.isArray(data.sent) ? data.sent : []
      const [openPrompt, setOpenPrompt] = useState('')
      const facts = {
        '会话': String(row?.chatKey ?? ''),
        '状态': String(row?.status ?? ''),
        '模型': String(row?.model ?? ''),
        '轮次': String(row?.rounds ?? ''),
        '令牌': `${big(usage.totalTokens)}（入 ${big(usage.promptTokens)} / ${big(usage.completionTokens)}）`,
        '缓存': `${big(usage.cachedTokens)} · ${usage.calls ?? 0} 次调用`,
        '上下文': data.contextTier ? `${data.contextTier}${data.contextLimit ? ` / 上限 ${big(data.contextLimit)}` : ''}` : '',
        '开始': when(row?.startedAt),
        '结束': when(row?.endedAt),
        '联网搜索': String(row?.webSearchCount ?? 0),
        '结束原因': String(data.finishReason ?? ''),
      }
      const systemPrompt = String(data.systemPrompt ?? '')
      const userPrompt = String(data.userPrompt ?? '')
      const fold = (key, title, text) => h(Fold, {
        title, note: `${text.length} 字符`,
        open: openPrompt === key,
        onToggle: () => setOpenPrompt(openPrompt === key ? '' : key),
        children: h('pre', { className: 'qa-trace-code soft' }, text.slice(0, 12000)),
      })

      return h('div', null,
        row?.activity ? h('div', { className: 'qa-note' }, `进行中：${row.activity}`) : null,
        row?.outcome ? h('div', { className: 'qa-note' }, `结果：${String(row.outcome)}`) : null,
        detail.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, detail.error) : null,
        h('div', { className: 'qa-bar', style: { marginTop: 8 } },
          h('button', { type: 'button', className: 'qa-btn', 'data-primary': 'true', onClick: () => void onOpenMessages() }, '看这段对话的消息'),
          h('span', { className: 'qa-tag' }, String(row?.chatKey ?? ''))),
        h(AutoKv, { value: facts }),
        h('div', { className: 'qa-sec' },
          h('div', { className: 'qa-sec-t' }, '本次提示词'),
          systemPrompt !== '' ? fold('system', '系统提示', systemPrompt) : null,
          userPrompt !== '' ? fold('user', '本次输入', userPrompt) : null),
        h('div', { className: 'qa-sec' },
          h('div', { className: 'qa-sec-t' }, '工具调用轨迹'),
          detail.loading && data.messages === undefined ? h('div', { className: 'qa-note' }, t('loading')) : h(TraceList, { detail: data, t })),
        sent.length > 0
          ? h('div', { className: 'qa-sec' },
              h('div', { className: 'qa-sec-t' }, `实际发出 ${sent.length} 条`),
              sent.map((item, index) => h('div', { key: index, className: 'qa-msg', 'data-self': 'true' },
                h('div', { className: 'qa-msg-h' }, `${item.type === 'image' ? '图片' : '文字'} · ${String(item.at ?? '')}`),
                h('div', { className: 'qa-msg-t' }, String(item.text ?? item.path ?? '')))))
          : null,
        messages ? h(Pane, { title: `对话消息 · ${messages.length} 条` }, h(MessageList, { messages, t })) : null)
    }

    function SessionsPage({ host, t }) {
      const api = useApi('/api/sessions')
      const [openId, setOpenId] = useState('')
      const [messages, setMessages] = useState(null)
      const [failure, setFailure] = useState('')
      const rows = firstArray(api.data, 'sessions')
        .slice()
        .sort((a, b) => Number(b?.startedAt ?? 0) - Number(a?.startedAt ?? 0))
      const current = rows.find((row) => String(row?.id ?? '') === openId) ?? null

      const pick = (row) => {
        const id = String(row?.id ?? '')
        setOpenId(id === openId ? '' : id)
        setMessages(null)
        setFailure('')
      }

      const loadMessages = async () => {
        const key = String(current?.chatKey ?? '').replace(':', '_')
        if (key === '') return
        setFailure('')
        try {
          setMessages(firstArray(await call(`/api/chats/${key}/messages?limit=300`, 'GET'), 'messages'))
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }

      const clearFinished = async () => {
        setFailure('')
        try {
          await call('/api/sessions/clear-finished', 'POST', {})
          await api.reload()
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }

      const items = rows.map((row) => h('div', {
        key: String(row?.id ?? Math.random()),
        className: 'qa-list-item',
        'data-on': openId === String(row?.id ?? '') ? 'true' : 'false',
        style: { display: 'block' },
        onClick: () => pick(row),
      },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h('span', { className: 'qa-dot', 'data-tone': row?.status === 'running' ? 'warn' : 'ok' }),
          h('span', { className: 'qa-list-main', style: { fontWeight: 600 } }, String(row?.chatKey ?? '')),
          h('span', { className: 'qa-tag' }, when(row?.startedAt, false))),
        h('div', { className: 'qa-mono', style: { marginTop: 4 } },
          `${row?.rounds ?? 0} · ${big(row?.usage?.totalTokens)} tok · ${String(row?.model ?? '')} · ${String(row?.status ?? '')}`),
        h('div', { className: 'qa-mono', style: { marginTop: 2 } },
          String(row?.trigger ?? '').slice(0, 60))))

      const right = current === null
        ? h('div', { className: 'qa-note', style: { marginTop: 0 } }, '← 点左侧任意一条会话，这里显示它的详情和消息')
        : h('div', { className: 'qa-split-body' },
            h(SessionDetail, { row: current, t, onOpenMessages: loadMessages, messages }))

      return h('div', null,
        h('div', { className: 'qa-bar' },
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void api.reload() }, t('refresh')),
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void clearFinished() }, t('clearFinished')),
          h('span', { className: 'qa-tag' }, `${t('count')} ${rows.length}`)),
        api.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, api.error) : null,
        failure ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, failure) : null,
        api.loading && rows.length === 0 ? h('div', { className: 'qa-note' }, t('loading')) : null,
        rows.length === 0 && !api.loading ? h('div', { className: 'qa-note' }, t('empty')) : null,
        rows.length > 0
          ? h('div', { className: 'qa-split' },
              h('div', { className: 'qa-split-l' },
                h('div', { className: 'qa-split-head' }, `${rows.length} 条会话 · 点一条看详情`),
                h('div', { className: 'qa-split-list' }, items)),
              h('div', { className: 'qa-split-r' }, right))
          : null,
      )
    }

    /* ── archive (the project calls it 存档) ────────────────────────────── */

    function ArchivePage({ host, t }) {
      const chats = useApi('/api/chats')
      const [picked, setPicked] = useState('')
      const [messages, setMessages] = useState(null)
      const [limit, setLimit] = useState(300)
      const [order, setOrder] = useState('desc')
      const [failure, setFailure] = useState('')
      const list = firstArray(chats.data, 'chats')

      const open = async (chat, nextLimit) => {
        setPicked(chat.key)
        setMessages(null)
        setFailure('')
        try {
          const data = await call(`/api/chats/${String(chat.key).replace(':', '_')}/messages?limit=${nextLimit ?? limit}`, 'GET')
          setMessages(firstArray(data, 'messages'))
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }

      return h('div', null,
        h('div', { className: 'qa-bar' },
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void chats.reload() }, t('refresh')),
          [200, 500, 2000].map((value) => h('button', {
            key: value, type: 'button', className: 'qa-btn', 'data-primary': limit === value ? 'true' : 'false',
            onClick: () => {
              setLimit(value)
              const chat = list.find((item) => item.key === picked)
              if (chat) void open(chat, value)
            },
          }, String(value))),
          h('span', { className: 'qa-tag' }, `${t('count')} ${list.length}`)),
        chats.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, chats.error) : null,
        failure ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, failure) : null,
        h('div', { className: 'qa-split' },
          h('div', { className: 'qa-split-l' },
            h('div', { className: 'qa-split-head' }, '聊天存档 · 点一条看消息'),
            h('div', { className: 'qa-split-list' }, list.length === 0
              ? h('div', { className: 'qa-list-item', style: { cursor: 'default' } }, t('empty'))
              : list.map((chat) => h('div', {
                  key: chat.key,
                  className: 'qa-list-item',
                  'data-on': picked === chat.key ? 'true' : 'false',
                  style: { display: 'block' },
                  onClick: () => void open(chat),
                },
                  h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
                    h('span', { className: 'qa-list-main', style: { fontWeight: 600 } },
                      chat.chatName || String(chat.key)),
                    h('span', { className: 'qa-tag' }, `${chat.total ?? 0} 条`)),
                  h('div', { className: 'qa-mono', style: { marginTop: 3 } },
                    `${String(chat.lastText ?? '').slice(0, 48)} · ${when(chat.lastTs)}`))))),
          h('div', { className: 'qa-split-r' },
            picked === ''
              ? h('div', { className: 'qa-note' }, '← 左边选一个会话')
              : h('div', null,
                  h('div', { className: 'qa-bar', style: { marginTop: 0 } },
                    h('span', { className: 'qa-tag' }, picked.replace('_', ':')),
                    messages ? h('span', { className: 'qa-tag' }, `${messages.length} 条`) : null,
                    h('button', {
                      type: 'button', className: 'qa-btn',
                      onClick: () => setOrder(order === 'desc' ? 'asc' : 'desc'),
                    }, order === 'desc' ? '最新在上 ⇅ 切换' : '最早在上 ⇅ 切换')),
                  messages
                    ? h(MessageList, { messages: order === 'desc' ? messages.slice().reverse() : messages, t })
                    : h('div', { className: 'qa-note' }, t('loading'))))),
      )
    }

    /* ── memory ────────────────────────────────────────────────────────── */

    function MemoryPage({ host, t }) {
      const api = useApi('/api/memory-files')
      const [chatKey, setChatKey] = useState('')
      const [detail, setDetail] = useState(null)
      const [memberId, setMemberId] = useState('')
      const [draft, setDraft] = useState({ name: '', note: '', impressions: '' })
      const [failure, setFailure] = useState('')
      const files = firstArray(api.data, 'files')
      const members = firstArray(detail, 'members')

      const path = chatKey.replace(':', '_')

      const loadChat = async (key) => {
        setChatKey(key)
        setMemberId('')
        setDetail(null)
        setFailure('')
        if (!key) return
        try {
          setDetail(await call('/api/memory-files/' + key.replace(':', '_'), 'GET'))
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }

      const pickMember = (member) => {
        setMemberId(String(member.userId))
        setDraft({
          name: String(member.name ?? ''),
          note: String(member.note ?? ''),
          impressions: JSON.stringify(member.impressions ?? [], null, 2),
        })
      }

      const saveMember = async () => {
        setFailure('')
        try {
          const impressions = draft.impressions.trim() === '' ? [] : JSON.parse(draft.impressions)
          await call(`/api/memory-files/${path}/members/${memberId}`, 'PUT', {
            name: draft.name, note: draft.note, impressions,
          })
          setDetail(await call('/api/memory-files/' + path, 'GET'))
          await api.reload()
        } catch (error) {
          setFailure(`保存失败：${String(error?.message ?? error)}`)
        }
      }

      const removeMember = async () => {
        setFailure('')
        try {
          await call(`/api/memory-files/${path}/members/${memberId}`, 'DELETE')
          setMemberId('')
          setDetail(await call('/api/memory-files/' + path, 'GET'))
        } catch (error) {
          setFailure(`删除失败：${String(error?.message ?? error)}`)
        }
      }

      const removeChat = async () => {
        setFailure('')
        try {
          await call('/api/memory-files/' + path, 'DELETE', undefined, { confirm: true })
          setChatKey('')
          setDetail(null)
          await api.reload()
        } catch (error) {
          setFailure(`删除本会话记忆：${String(error?.message ?? error)}`)
        }
      }

      const consolidate = async () => {
        setFailure('')
        try {
          await call('/api/memory-files/consolidate', 'POST', { chatKey, force: true })
          setFailure('已发起整理（后台跑，完成后事件流里会有 memory-update）')
        } catch (error) {
          setFailure(`整理失败：${String(error?.message ?? error)}`)
        }
      }

      return h('div', null,
        h('div', { className: 'qa-bar' },
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void api.reload() }, t('refresh')),
          h('span', { className: 'qa-tag' }, `${t('count')} ${files.length}`)),
        api.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, api.error) : null,
        failure ? h('div', { className: 'qa-note', 'data-tone': 'warn' }, failure) : null,
        h('div', { className: 'qa-split' },
          h('div', { className: 'qa-split-l' },
            h('div', { className: 'qa-split-head' }, `记忆档案 · ${files.length} 个会话`),
            h('div', { className: 'qa-split-list' }, files.length === 0
              ? h('div', { className: 'qa-list-item', style: { cursor: 'default' } }, t('empty'))
              : files.map((file) => h('div', {
                  key: file.chatKey,
                  className: 'qa-list-item',
                  'data-on': chatKey === file.chatKey ? 'true' : 'false',
                  style: { display: 'block' },
                  onClick: () => void loadChat(chatKey === file.chatKey ? '' : file.chatKey),
                },
                  h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                    h('span', { className: 'qa-list-main', style: { fontWeight: 600 } }, file.chatKey),
                    file.consolidating ? h('span', { className: 'qa-tag' }, '整理中') : null),
                  h('div', { className: 'qa-mono', style: { marginTop: 3 } },
                    `${file.memberCount} · ${file.impressionCount} 条印象`))))),
          h('div', { className: 'qa-split-r' },
            chatKey
              ? h('div', { className: 'qa-split-body' },
                  h('div', { className: 'qa-bar', style: { marginTop: 0 } },
                    h('span', { className: 'qa-tag' }, chatKey),
                    h('button', { type: 'button', className: 'qa-btn', onClick: () => void consolidate() }, '整理记忆'),
                    h('button', {
                      type: 'button', className: 'qa-btn', 'data-danger': 'true',
                      onClick: () => void removeChat(),
                    }, '删除本会话记忆')),
                  h(AutoTable, {
                    rows: members, t, prefer: ['userId', 'name', 'note', 'updatedAt'],
                    picked: members.findIndex((member) => String(member.userId) === memberId),
                    onPick: pickMember,
                  }),
                  h(Pane, { title: t('chatImpressions') },
                    (detail?.memberImpression ?? []).length === 0
                      ? h('div', { className: 'qa-note' }, t('empty'))
                      : h('div', { className: 'qa-log', style: { maxHeight: 200 } },
                          (detail?.memberImpression ?? []).map((row, index) =>
                            h('div', { key: index },
                              h('b', null, `[${row.target ?? row.userId}] `),
                              String(row.content ?? ''))))),
                  memberId
                    ? h('div', { style: { marginTop: 12 } },
                        h('div', { className: 'qa-field' },
                          h('span', { className: 'qa-label' }, '名字'),
                          h('input', {
                            className: 'qa-input', value: draft.name,
                            onChange: (event) => setDraft({ ...draft, name: event.target.value }),
                          })),
                        h('div', { className: 'qa-field' },
                          h('span', { className: 'qa-label' }, '备注'),
                          h('textarea', {
                            className: 'qa-area', value: draft.note,
                            onChange: (event) => setDraft({ ...draft, note: event.target.value }),
                          })),
                        h('div', { className: 'qa-field' },
                          h('span', { className: 'qa-label' }, '印象（JSON 数组）'),
                          h('textarea', {
                            className: 'qa-area', style: { minHeight: 140 }, value: draft.impressions,
                            onChange: (event) => setDraft({ ...draft, impressions: event.target.value }),
                          })),
                        h('div', { className: 'qa-row', style: { marginTop: 0 } },
                          h('button', { type: 'button', className: 'qa-btn', 'data-primary': 'true', onClick: () => void saveMember() }, t('save')),
                          h('button', { type: 'button', className: 'qa-btn', 'data-danger': 'true', onClick: () => void removeMember() }, '删除这个人')))
                    : null)
              : h('div', { className: 'qa-note', style: { marginTop: 0 } }, '点左侧任一个会话，这里显示它的成员与印'))),
      )
    }

    /* ── persona ───────────────────────────────────────────────────────── */

    function PersonaPage({ host, t }) {
      const config = useApi('/api/config')
      const templates = useApi('/api/persona-templates')
      const [draft, setDraft] = useState(null)
      const [open, setOpen] = useState('identity')
      const [pick, setPick] = useState('')
      const [fresh, setFresh] = useState({ name: '', text: '', customRules: '' })
      const [preview, setPreview] = useState(null)
      const [note, setNote] = useState('')
      const [failure, setFailure] = useState('')
      const persona = config.data?.persona ?? {}
      const base = {
        botName: String(persona.botName ?? ''),
        selfNickname: String(persona.selfNickname ?? ''),
        participation: String(persona.participation ?? 'medium'),
        customRules: String(persona.customRules ?? ''),
        systemPromptOverride: String(persona.systemPromptOverride ?? ''),
        roleText: String(persona.roleText ?? ''),
      }
      const value = draft ?? base
      const dirty = draft !== null
      const set = (patch) => { setNote(''); setDraft({ ...value, ...patch }) }
      const list = firstArray(templates.data, 'templates')
      const customs = list.filter((item) => item.builtin !== true)
      const participationLabel = { low: '少插话（low）', medium: '正常（medium）', high: '活跃（high）' }

      const apply = async (label, task) => {
        setFailure('')
        setNote('')
        try {
          await task()
          setNote(label)
        } catch (error) {
          setFailure(`${label}：${String(error?.message ?? error)}`)
        }
      }

      const save = () => apply('人设已保存', async () => {
        await call('/api/config', 'POST', { persona: value })
        setDraft(null)
        await config.reload()
      })

      const runPreview = () => apply('', async () => {
        setPreview(null)
        const data = await call('/api/prompt-preview', 'POST', {})
        setPreview({
          text: typeof data === 'string' ? data : String(data?.systemPrompt ?? JSON.stringify(data, null, 2)),
          tools: Array.isArray(data?.tools) ? data.tools.length : 0,
        })
      })

      const useTemplate = (template) => {
        set({ roleText: String(template.text ?? '') })
        setNote(`已套用{template.name}」，记得点保存。`)
      }

      const createTemplate = () => apply('模板已创建', async () => {
        if (!fresh.name.trim() || !fresh.text.trim()) throw new Error('名称和角色设定都不能为空')
        await call('/api/persona-templates', 'POST', fresh)
        setFresh({ name: '', text: '', customRules: '' })
        await templates.reload()
      })

      const removeTemplate = (template) => apply('模板已删除', async () => {
        await call(`/api/persona-templates/${encodeURIComponent(template.id)}`, 'DELETE', {})
        await templates.reload()
      })

      return h('div', null,
        config.loading ? h('div', { className: 'qa-note' }, t('loading')) : null,
        config.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, config.error) : null,
        h('div', { className: 'qa-bar' },
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void config.reload() }, t('refresh')),
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void runPreview() }, t('personaPreview')),
          h('button', {
            type: 'button', className: 'qa-btn', 'data-primary': 'true', disabled: !dirty,
            onClick: () => void save(),
          }, dirty ? '保存人设（有改动）' : '保存人设'),
          dirty ? h('button', { type: 'button', className: 'qa-btn', onClick: () => { setDraft(null); setNote('') } }, '还原') : null),
        h(Saved, { note, failure }),

        h('div', { className: 'qa-stat-row' },
          h(Stat, { label: '角色卡字数', value: h('span', { className: 'qa-count' }, String(value.roleText.length)) }),
          h(Stat, { label: '参与度', value: participationLabel[value.participation] ?? value.participation }),
          h(Stat, { label: '自定义人设', value: String(customs.length) }),
          h(Stat, { label: '模板总数', value: String(list.length) })),

        h('div', { style: { marginTop: 16 } },
          h(Fold, {
            title: '身份与参与度', note: `${value.botName || '未命名'} · ${value.participation}`,
            open: open === 'identity', onToggle: () => setOpen(open === 'identity' ? '' : 'identity'),
          },
            h('div', { className: 'qa-two' },
              h(Labeled, { label: t('personaName') }, h(TextBox, { value: value.botName, onChange: (next) => set({ botName: next }) })),
              h(Labeled, { label: t('personaNick') }, h(TextBox, { value: value.selfNickname, onChange: (next) => set({ selfNickname: next }) }))),
            h(Labeled, {
              label: '参与',
              hint: '写进提示词的「该多主动」参考：low 少插话 / medium 正常 / high 活跃。',
            }, h(Pick, {
              value: value.participation,
              onChange: (next) => set({ participation: next }),
              options: [
                { value: 'low', label: 'low（少插话）' },
                { value: 'medium', label: 'medium（正常）' },
                { value: 'high', label: 'high（活跃）' },
              ],
            })),
            h(Labeled, {
              label: '附加规则（customRules）',
              hint: '拼在角色卡后面的一小段硬规则，适合放「不许做什么」这类短句。',
            }, h(TextBox, { value: value.customRules, area: true, rows: 4, onChange: (next) => set({ customRules: next }) }))),

          h(Fold, {
            title: '角色卡', note: `${value.roleText.length} 字`,
            open: open === 'card', onToggle: () => setOpen(open === 'card' ? '' : 'card'),
          },
            h('div', { className: 'qa-hint2', style: { marginBottom: 8 } },
              '这就是 persona.roleText，整个粘进系统提示词。改完点上面的保存。'),
            h(TextBox, { value: value.roleText, area: true, rows: 18, onChange: (next) => set({ roleText: next }) })),

          h(Fold, {
            title: '系统提示词覆盖（systemPromptOverride）',
            note: value.systemPromptOverride ? `${value.systemPromptOverride.length} · 已启用` : '未启',
            open: open === 'override', onToggle: () => setOpen(open === 'override' ? '' : 'override'),
          },
            h('div', { className: 'qa-hint2', style: { marginBottom: 8 } },
              '非空时整段替换默认系统提示词 —— 记忆、工具说明、作息这些都不再自动拼进去，慎用。'),
            h(TextBox, { value: value.systemPromptOverride, area: true, rows: 10, onChange: (next) => set({ systemPromptOverride: next }) })),

          h(Fold, {
            title: '人设模板', note: `${list.length} · 内置 ${list.length - customs.length}`,
            open: open === 'templates', onToggle: () => setOpen(open === 'templates' ? '' : 'templates'),
          },
            h('div', { className: 'qa-inline', style: { marginTop: 0, marginBottom: 10 } },
              h(Pick, {
                value: pick, placeholder: '选一个模板',
                onChange: (next) => setPick(next),
                options: list.map((item) => ({ value: String(item.id), label: `${item.name}${item.builtin === true ? '（内置）' : ''}` })),
              }),
              h('button', {
                type: 'button', className: 'qa-btn', disabled: !pick,
                onClick: () => {
                  const found = list.find((item) => String(item.id) === pick)
                  if (found) useTemplate(found)
                },
              }, '套用到角色卡')),
            list.length === 0
              ? h('div', { className: 'qa-note' }, '还没有模板')
              : list.map((item) => h('div', { key: String(item.id), className: 'qa-skill' },
                h('div', { className: 'qa-skill-h' },
                  h('span', { className: 'qa-skill-n' }, String(item.name ?? item.id)),
                  h(Pill, { tone: item.builtin === true ? 'default' : 'brand' }, item.builtin === true ? '内置' : '自定义'),
                  h('span', { className: 'qa-skill-v' }, `${String(item.text ?? '').length} 字`),
                  h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
                    h('button', { type: 'button', className: 'qa-mini', onClick: () => useTemplate(item) }, '套用'),
                    item.builtin === true
                      ? null
                      : h('button', {
                          type: 'button', className: 'qa-mini', 'data-danger': 'true',
                          onClick: () => void removeTemplate(item),
                        }, '删除'))),
                item.customRules ? h('div', { className: 'qa-hint2', style: { marginTop: 6 } }, `附加规则：${String(item.customRules).slice(0, 120)}`) : null)),
            h('div', { className: 'qa-skill', style: { marginTop: 12 } },
              h('div', { className: 'qa-skill-h' }, h('span', { className: 'qa-skill-n' }, '新建自定义人设')),
              h('div', { style: { marginTop: 10 } },
                h(Labeled, { label: '名称' }, h(TextBox, { value: fresh.name, placeholder: '例：伊蕾娜', onChange: (next) => setFresh({ ...fresh, name: next }) })),
                h(Labeled, { label: '角色设定' }, h(TextBox, { value: fresh.text, area: true, rows: 6, onChange: (next) => setFresh({ ...fresh, text: next }) })),
                h(Labeled, { label: '附加规则（可选）' }, h(TextBox, { value: fresh.customRules, onChange: (next) => setFresh({ ...fresh, customRules: next }) })),
                h('button', { type: 'button', className: 'qa-btn', 'data-primary': 'true', onClick: () => void createTemplate() }, '创建')))),

          preview
            ? h(Pane, {
                title: t('personaPreview'),
                note: t('personaPreviewNote').replace('{n}', String(preview.tools)),
              }, h('pre', { className: 'qa-log', style: { maxHeight: 420 } }, preview.text))
            : null),
      )
    }

    /* ── models ────────────────────────────────────────────────────────── */

    function ModelsPage({ host, t }) {
      const providers = useApi('/api/providers')
      const config = useApi('/api/config')
      const [draft, setDraft] = useState(null)
      const [keys, setKeys] = useState({})
      const [found, setFound] = useState({})
      const [pick, setPick] = useState({ fallbackProvider: '', fallbackModel: '' })
      const [fresh, setFresh] = useState({ baseUrl: '', apiKey: '', models: '' })
      const [note, setNote] = useState('')
      const [failure, setFailure] = useState('')
      const [result, setResult] = useState('')
      const rows = firstArray(providers.data, 'providers')
      const api = config.data?.api ?? {}
      const base = {
        provider: String(api.provider ?? ''),
        model: String(api.model ?? ''),
        baseUrl: String(api.baseUrl ?? ''),
        visionModel: String(api.visionModel ?? ''),
        videoModel: String(api.videoModel ?? ''),
        temperature: api.temperature ?? 0.7,
        maxRounds: api.maxRounds ?? 12,
        timeoutMs: api.timeoutMs ?? 180000,
        thinkingMode: String(api.thinkingMode ?? 'auto'),
        thinkingEffort: String(api.thinkingEffort ?? ''),
        thinkingBudget: api.thinkingBudget ?? 0,
        fallbackModels: Array.isArray(api.fallbackModels) ? api.fallbackModels : [],
      }
      const value = { ...base, ...(draft ?? {}) }
      const dirty = draft !== null
      const set = (patch) => { setNote(''); setDraft({ ...value, ...patch }) }
      const labelOf = (provider) => String(provider?.displayName ?? provider?.id ?? '?')
      const modelsOf = (providerId) => {
        const provider = rows.find((item) => String(item.id) === String(providerId))
        return (provider?.models ?? []).map((id) => ({ value: String(id), label: String(id) }))
      }
      const everyModel = rows.flatMap((provider) =>
        (provider.models ?? []).map((id) => ({ value: String(id), label: `${labelOf(provider)} · ${id}` })))
      const current = rows.find((item) => String(item.id) === value.provider) ?? null

      const act = async (label, task) => {
        setFailure('')
        setNote('')
        setResult('')
        try {
          const data = await task()
          if (data !== undefined) setResult(typeof data === 'string' ? data : JSON.stringify(data, null, 2).slice(0, 4000))
          setNote(label)
        } catch (error) {
          setFailure(`${label}{String(error?.message ?? error)}`)
        }
      }

      const saveApi = () => act('模型配置已保存', async () => {
        await call('/api/config', 'POST', {
          api: {
            provider: value.provider, model: value.model, baseUrl: value.baseUrl,
            visionModel: value.visionModel, videoModel: value.videoModel,
            temperature: Number(value.temperature), maxRounds: Number(value.maxRounds),
            timeoutMs: Number(value.timeoutMs), thinkingMode: value.thinkingMode,
            thinkingEffort: value.thinkingEffort, thinkingBudget: Number(value.thinkingBudget),
            fallbackModels: value.fallbackModels,
          },
        })
        setDraft(null)
        await config.reload()
        return undefined
      })

      const testAll = () => act('测试完成', async () => {
        const data = await call('/api/providers/test-all', 'POST', {})
        await providers.reload()
        return data
      })

      const testOne = (provider) => act(`${labelOf(provider)} 测试完成`, async () => {
        const data = await call('/api/providers/test-one', 'POST', { providerId: provider.id })
        return data
      })

      const refreshPrices = () => act('价目已刷新', async () => call('/api/model-prices/refresh', 'POST', {}))

      const fetchModels = (provider) => act(`${labelOf(provider)} 拉取完成`, async () => {
        const data = await call('/api/providers/fetch-models', 'POST', {
          providerId: provider.id, baseUrl: provider.baseURL,
        })
        const models = Array.isArray(data?.models) ? data.models : []
        setFound({ ...found, [provider.id]: models.map((item) => String(item.id ?? item)) })
        return `拉到 ${models.length} 个模型`
      })

      const addModel = async (provider, modelId) => {
        setFailure('')
        try {
          await call('/api/providers/models', 'POST', { providerId: provider.id, models: [modelId] })
          const rest = (found[provider.id] ?? []).filter((id) => id !== modelId)
          setFound({ ...found, [provider.id]: rest })
          await providers.reload()
          setNote(`已加入 ${modelId}`)
        } catch (error) {
          setFailure(`加模型：${String(error?.message ?? error)}`)
        }
      }

      const dropModel = async (provider, modelId) => {
        setFailure('')
        try {
          await call('/api/providers/models', 'DELETE', { providerId: provider.id, modelId })
          await providers.reload()
          setNote(`已移除 ${modelId}`)
        } catch (error) {
          setFailure(`移除模型失败：${String(error?.message ?? error)}`)
        }
      }

      const saveKey = async (provider) => {
        const typed = String(keys[provider.id] ?? '').trim()
        if (!typed) { setFailure('先填一个 Key 再保存'); return }
        setFailure('')
        try {
          await call('/api/providers/set-key', 'POST', { providerId: provider.id, apiKey: typed })
          setKeys({ ...keys, [provider.id]: '' })
          await providers.reload()
          setNote(`${labelOf(provider)} Key 已保存`)
        } catch (error) {
          setFailure(`保存 Key 失败：${String(error?.message ?? error)}`)
        }
      }

      const dropProvider = async (provider) => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function'
          && !window.confirm(`删除提供商「${labelOf(provider)}」？它的 Key 与模型目录会一起没。`)) return
        setFailure('')
        try {
          await call('/api/providers', 'DELETE', { providerId: provider.id })
          await providers.reload()
          setNote(`已删除 ${labelOf(provider)}`)
        } catch (error) {
          setFailure(`删除提供商：${String(error?.message ?? error)}`)
        }
      }

      const addProvider = () => act('提供商已添加', async () => {
        if (!fresh.baseUrl.trim()) throw new Error('Base URL 不能为空')
        await call('/api/providers', 'POST', {
          baseUrl: fresh.baseUrl.trim(),
          apiKey: fresh.apiKey.trim(),
          models: fresh.models.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean),
        })
        setFresh({ baseUrl: '', apiKey: '', models: '' })
        await providers.reload()
        return undefined
      })

      const addFallback = () => {
        if (!pick.fallbackModel) return
        const next = value.fallbackModels.filter((item) => String(item.model) !== pick.fallbackModel)
        set({ fallbackModels: next.concat([{ model: pick.fallbackModel, provider: pick.fallbackProvider }]) })
      }

      return h('div', null,
        config.loading ? h('div', { className: 'qa-note' }, t('loading')) : null,
        h('div', { className: 'qa-bar' },
          h('button', { type: 'button', className: 'qa-btn', onClick: () => { void providers.reload(); void config.reload() } }, t('refresh')),
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void testAll() }, t('testProvider')),
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void refreshPrices() }, t('refreshPrices')),
          h('button', {
            type: 'button', className: 'qa-btn', 'data-primary': 'true', disabled: !dirty,
            onClick: () => void saveApi(),
          }, dirty ? '保存模型配置（有改动）' : '保存模型配置'),
          dirty ? h('button', { type: 'button', className: 'qa-btn', onClick: () => setDraft(null) }, '还原') : null),
        h(Saved, { note, failure }),
        providers.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, providers.error) : null,

        h('div', { className: 'qa-stat-row' },
          h(Stat, { label: '主模型', value: value.model || '—', hint: current ? labelOf(current) : '' }),
          h(Stat, { label: '提供商', value: String(rows.length) }),
          h(Stat, { label: '备用模型', value: String(value.fallbackModels.length) }),
          h(Stat, { label: '思考模式', value: value.thinkingMode })),

        h('div', { style: { marginTop: 16 } },
          h(Pane, { title: '当前使用', note: '主模型挂了会按备用列表顺序降级。' },
            h('div', { className: 'qa-two' },
              h(Labeled, { label: '提供' }, h(Pick, {
                value: value.provider, placeholder: '选提供商',
                onChange: (next) => {
                  const provider = rows.find((item) => String(item.id) === next)
                  const first = provider?.models?.[0] ?? ''
                  set({ provider: next, model: String(first) || value.model })
                },
                options: rows.map((provider) => ({ value: String(provider.id), label: labelOf(provider) })),
              })),
              h(Labeled, { label: '模型' }, h(Pick, {
                value: value.model, placeholder: current ? '选模型' : '先选提供商',
                onChange: (next) => set({ model: next }),
                options: modelsOf(value.provider),
              }))),
            h(Labeled, {
              label: 'Base URL',
              hint: '请求发到这个地址；换提供商时要一起改，或者只改提供商让它自动带上。',
            }, h(TextBox, { value: value.baseUrl, onChange: (next) => set({ baseUrl: next }) })),
            h('div', { className: 'qa-two' },
              h(Labeled, { label: '视觉模型（看图）' }, h(Pick, {
                value: value.visionModel, placeholder: '不用',
                onChange: (next) => set({ visionModel: next }),
                options: everyModel,
              })),
              h(Labeled, { label: '视频模型' }, h(Pick, {
                value: value.videoModel, placeholder: '不用',
                onChange: (next) => set({ videoModel: next }),
                options: everyModel,
              }))),
            h('div', { className: 'qa-two' },
              h(Labeled, { label: '温度 temperature', hint: '0~2，越高越发散。' },
                h(NumberBox, { value: value.temperature, step: 0.1, min: 0, max: 2, onChange: (next) => set({ temperature: next }) })),
              h(Labeled, { label: '最大轮次 maxRounds', hint: '一次处理里最多几轮工具调用。' },
                h(NumberBox, { value: value.maxRounds, min: 1, max: 64, onChange: (next) => set({ maxRounds: next }) }))),
            h('div', { className: 'qa-two' },
              h(Labeled, { label: '超时 timeoutMs' },
                h(NumberBox, { value: value.timeoutMs, step: 1000, min: 5000, onChange: (next) => set({ timeoutMs: next }) })),
              h(Labeled, { label: '思考预算 thinkingBudget', hint: '0 = 用模型默认。' },
                h(NumberBox, { value: value.thinkingBudget, step: 256, min: 0, onChange: (next) => set({ thinkingBudget: next }) }))),
            h('div', { className: 'qa-two' },
              h(Labeled, { label: '思考模式 thinkingMode', hint: 'auto 让核心按模型方言决定。' }, h(Pick, {
                value: value.thinkingMode,
                onChange: (next) => set({ thinkingMode: next }),
                options: [
                  { value: 'auto', label: 'auto（自动）' },
                  { value: 'on', label: 'on（总是开）' },
                  { value: 'off', label: 'off（总是关）' },
                ],
              })),
              h(Labeled, { label: '思考强度 thinkingEffort' }, h(Pick, {
                value: value.thinkingEffort, placeholder: '默认',
                onChange: (next) => set({ thinkingEffort: next }),
                options: ['off', 'low', 'medium', 'high', 'xhigh', 'max'].map((item) => ({ value: item, label: item })),
              })))),

          h(Pane, { title: '备用模型（故障降级）', note: '主模型失败后按顺序重试，空着就不降级。' },
            value.fallbackModels.length === 0
              ? h('div', { className: 'qa-hint2' }, '还没有备用模型。')
              : h('div', { className: 'qa-chips', style: { marginBottom: 10 } },
                  value.fallbackModels.map((item, index) => h('span', { key: `${item.model}-${index}`, className: 'qa-chip' },
                    h('span', null, `${index + 1}. ${item.model}`),
                    h('button', {
                      type: 'button', title: '移除',
                      onClick: () => set({ fallbackModels: value.fallbackModels.filter((_, i) => i !== index) }),
                    }, '×')))),
            h('div', { className: 'qa-inline', style: { marginTop: 0 } },
              h(Pick, {
                value: pick.fallbackProvider, placeholder: '提供商',
                onChange: (next) => setPick({ fallbackProvider: next, fallbackModel: '' }),
                options: rows.map((provider) => ({ value: String(provider.id), label: labelOf(provider) })),
              }),
              h(Pick, {
                value: pick.fallbackModel, placeholder: '模型',
                onChange: (next) => setPick({ ...pick, fallbackModel: next }),
                options: modelsOf(pick.fallbackProvider),
              }),
              h('button', { type: 'button', className: 'qa-btn', disabled: !pick.fallbackModel, onClick: addFallback }, '加进备用'))),

          h(Pane, { title: '提供商', note: 'Key 只写不读：接口回的是掩码，这里也不会显示明文。' },
            providers.loading ? h('div', { className: 'qa-note' }, t('loading')) : null,
            rows.length === 0 ? h('div', { className: 'qa-note' }, '还没有提供商。') : null,
            rows.map((provider) => h('div', { key: String(provider.id), className: 'qa-prov' },
              h('div', { className: 'qa-prov-h' },
                h('span', { className: 'qa-skill-n' }, labelOf(provider)),
                h(Pill, { tone: provider.hasKey ? 'ok' : 'warn' }, provider.hasKey ? '已存 Key' : '无 Key'),
                provider.apiKeyFrom ? h(Pill, null, `Key 来自 ${provider.apiKeyFrom}`) : null,
                h(Pill, null, `${(provider.models ?? []).length} 个模型`),
                h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
                  h('button', { type: 'button', className: 'qa-mini', onClick: () => void fetchModels(provider) }, '拉取模型'),
                  h('button', { type: 'button', className: 'qa-mini', onClick: () => void testOne(provider) }, '测试'),
                  h('button', { type: 'button', className: 'qa-mini', 'data-danger': 'true', onClick: () => void dropProvider(provider) }, '删除'))),
              h('div', { className: 'qa-hint2', style: { marginTop: 6 } }, String(provider.baseURL ?? '')),
              h('div', { className: 'qa-chips', style: { marginTop: 8 } },
                (provider.models ?? []).map((id) => h('span', { key: String(id), className: 'qa-chip' },
                  h('span', null, String(id)),
                  h('button', { type: 'button', title: '移除模型', onClick: () => void dropModel(provider, id) }, '×')))),
              (found[provider.id] ?? []).length > 0
                ? h('div', { style: { marginTop: 10 } },
                    h('div', { className: 'qa-hint2' }, `拉到 ${found[provider.id].length} 个，点一下加进来：`),
                    h('div', { className: 'qa-chips', style: { marginTop: 6 } },
                      found[provider.id].map((id) => h('button', {
                        key: id, type: 'button', className: 'qa-mini',
                        onClick: () => void addModel(provider, id),
                      }, `+ ${id}`))))
                : null,
              h('div', { className: 'qa-inline' },
                h('input', {
                  className: 'qa-input', type: 'password', placeholder: provider.hasKey ? '新 Key（留空不动）' : 'API Key',
                  value: keys[provider.id] ?? '',
                  onChange: (event) => setKeys({ ...keys, [provider.id]: event.target.value }),
                }),
                h('button', { type: 'button', className: 'qa-btn', onClick: () => void saveKey(provider) }, '保存 Key'))))),

          h(Pane, { title: '新增提供商', note: 'Base URL 填到 /v1 之前那一层，例如 https://api.deepseek.com。' },
            h(Labeled, { label: 'Base URL' }, h(TextBox, { value: fresh.baseUrl, placeholder: 'https://api.example.com', onChange: (next) => setFresh({ ...fresh, baseUrl: next }) })),
            h(Labeled, { label: 'API Key', hint: '可以不填，之后在卡片里补。' }, h(TextBox, { value: fresh.apiKey, onChange: (next) => setFresh({ ...fresh, apiKey: next }) })),
            h(Labeled, { label: '模型（逗号分隔）' }, h(TextBox, { value: fresh.models, placeholder: 'deepseek-chat, deepseek-reasoner', onChange: (next) => setFresh({ ...fresh, models: next }) })),
            h('button', { type: 'button', className: 'qa-btn', 'data-primary': 'true', onClick: () => void addProvider() }, '添加')),

          result ? h('pre', { className: 'qa-log', style: { maxHeight: 260 } }, result) : null,
          h(Tests, { host, t })),
      )
    }

    /* ── skills ────────────────────────────────────────────────────────── */

    function SkillsPage({ host, t }) {
      const skills = useApi('/api/skills')
      const availability = useApi('/api/tools/availability')
      const capabilities = useApi('/api/skills/capabilities')
      const [query, setQuery] = useState('')
      const [filter, setFilter] = useState('all')
      const [forms, setForms] = useState({})
      const [openId, setOpenId] = useState('')
      const [busy, setBusy] = useState('')
      const [note, setNote] = useState('')
      const [failure, setFailure] = useState('')
      const rows = firstArray(skills.data, 'skills', 'installed', 'items')
      const tools = firstArray(availability.data, 'tools')
      const caps = firstArray(capabilities.data, 'capabilities')
      const summary = skills.data?.summary ?? {}
      const uninstalled = Array.isArray(skills.data?.uninstalled) ? skills.data.uninstalled : []
      const toolCount = (id) => tools.filter((tool) => tool.skillId === id).length
      const stateOf = (skill) => {
        if (skill.loadError) return 'loadError'
        if (skill.active) return 'active'
        if (skill.enabled) return 'enabled'
        return 'disabled'
      }
      const keyword = query.trim().toLowerCase()
      const visible = rows.filter((skill) => {
        const state = stateOf(skill)
        if (filter !== 'all' && state !== filter) return false
        if (!keyword) return true
        return `${skill.id} ${skill.name} ${skill.description} ${skill.category}`.toLowerCase().includes(keyword)
      })
      const counts = {
        all: rows.length,
        active: rows.filter((skill) => stateOf(skill) === 'active').length,
        enabled: rows.filter((skill) => stateOf(skill) === 'enabled' && !skill.active).length,
        disabled: rows.filter((skill) => stateOf(skill) === 'disabled').length,
        loadError: rows.filter((skill) => stateOf(skill) === 'loadError').length,
      }
      const refreshAll = async () => {
        await skills.reload()
        await availability.reload()
        await capabilities.reload()
      }
      const act = async (label, path, body) => {
        setFailure('')
        setNote('')
        try {
          await call(path, 'POST', body ?? {})
          await refreshAll()
          setNote(`${label} 完成`)
        } catch (error) {
          setFailure(`${label}{String(error?.message ?? error)}`)
        }
      }
      const toggle = async (skill) => {
        setBusy(skill.id)
        setFailure('')
        setNote('')
        try {
          await call(`/api/skills/${encodeURIComponent(skill.id)}`, 'POST', { enabled: !skill.enabled })
          await refreshAll()
          setNote(`${skill.name ?? skill.id} ${skill.enabled ? '已停用' : '已启用'}`)
        } catch (error) {
          setFailure(`切换 ${skill.id} 失败：${String(error?.message ?? error)}`)
        } finally {
          setBusy('')
        }
      }
      const draftOf = (skill) => forms[skill.id] ?? { ...(skill.settings ?? {}) }
      const edit = (skill, key, next) => setForms({ ...forms, [skill.id]: { ...draftOf(skill), [key]: next } })
      const saveSettings = async (skill) => {
        setBusy(skill.id)
        setFailure('')
        setNote('')
        try {
          await call(`/api/skills/${encodeURIComponent(skill.id)}`, 'POST', { settings: draftOf(skill) })
          setForms((current) => {
            const next = { ...current }
            delete next[skill.id]
            return next
          })
          await refreshAll()
          setNote(`${skill.name ?? skill.id} 的设置已保存`)
        } catch (error) {
          setFailure(`保存设置失败：${String(error?.message ?? error)}`)
        } finally {
          setBusy('')
        }
      }
      const chip = (key, label) => h('button', {
        key, type: 'button', className: 'qa-btn', onClick: () => setFilter(key),
        'data-primary': filter === key ? 'true' : undefined,
      }, `${label} ${counts[key]}`)

      return h('div', null,
        h('div', { className: 'qa-bar' },
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void refreshAll() }, t('refresh')),
          h('button', { type: 'button', className: 'qa-btn', onClick: () => void act('重载技能', '/api/skills/reload') }, t('reload')),
          h('button', {
            type: 'button', className: 'qa-btn',
            disabled: uninstalled.length === 0,
            onClick: () => void act('清理残留', '/api/skills/cleanup', { ids: uninstalled.map((item) => String(item.id ?? item)) }),
          }, t('cleanup'))),
        h(Saved, { note, failure }),
        skills.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, skills.error) : null,

        h('div', { className: 'qa-stat-row' },
          h(Stat, { label: '技能', value: String(summary.total ?? rows.length), hint: `启用 ${summary.active ?? counts.active}` }),
          h(Stat, { label: '已停用', value: String(summary.disabled ?? counts.disabled) }),
          h(Stat, { label: '加载异常', value: String(summary.broken ?? counts.loadError) }),
          h(Stat, {
            label: '工具可用',
            value: `${tools.filter((tool) => tool.enabled !== false).length}/${tools.length}`,
            hint: `能力 ${caps.filter((item) => item.available).length}/${caps.length}`,
          })),

        h('div', { className: 'qa-inline', style: { marginTop: 14 } },
          h('input', {
            className: 'qa-input', placeholder: '搜技能：id / 名字 / 说明',
            value: query, onChange: (event) => setQuery(event.target.value),
          }),
          chip('all', '全部'), chip('active', '运行中'), chip('enabled', '仅启用'),
          chip('disabled', '已停'), chip('loadError', '异常')),

        h('div', { style: { marginTop: 12 } },
          skills.loading ? h('div', { className: 'qa-note' }, t('loading')) : null,
          visible.length === 0 ? h('div', { className: 'qa-note' }, '没有匹配的技能。') : null,
          visible.map((skill) => {
            const state = stateOf(skill)
            const schema = skill.configSchema ?? null
            const fields = schema ? Object.keys(schema) : []
            const dirty = forms[skill.id] !== undefined
            const open = openId === skill.id
            return h('div', { key: skill.id, className: 'qa-skill' },
              h('div', { className: 'qa-skill-h' },
                h('button', {
                  type: 'button', className: 'qa-skill-n',
                  onClick: () => setOpenId(open ? '' : skill.id),
                  title: open ? '收起' : '展开详情',
                }, `${open ? '▾' : '▸'} ${skill.name ?? skill.id}`),
                h(Pill, { tone: toneFor(state) }, state === 'active' ? '运行中' : state === 'enabled' ? '已启用' : state === 'disabled' ? '已停用' : '加载失败'),
                skill.deprecated ? h(Pill, { tone: 'warn' }, '已弃用') : null,
                skill.kind ? h(Pill, null, String(skill.kind)) : null,
                h('span', { className: 'qa-count' }, `${toolCount(skill.id)} 工具`),
                h('div', { className: 'qa-skill-x' },
                  h('button', {
                    type: 'button', className: 'qa-mini', disabled: busy === skill.id,
                    onClick: () => void toggle(skill),
                  }, skill.enabled ? '停用' : '启用'))),
              skill.description ? h('div', { className: 'qa-skill-d' }, String(skill.description)) : null,
              open
                ? h('div', { className: 'qa-skill-body' },
                    h('div', { className: 'qa-kv' },
                      h('div', null, h('span', null, '版本'), h('span', null, String(skill.version ?? ''))),
                      h('div', null, h('span', null, '分类'), h('span', null, String(skill.category ?? ''))),
                      h('div', null, h('span', null, '来源'), h('span', null, String(skill.source ?? skill.dir ?? ''))),
                      h('div', null, h('span', null, '目录'), h('span', { className: 'qa-mono', style: { wordBreak: 'break-all' } }, String(skill.dir ?? '')))),
                    (skill.capabilities ?? []).length > 0
                      ? h('div', { style: { marginTop: 8 } },
                          h('div', { className: 'qa-hint2' }, `实现的能力：${(skill.capabilities ?? []).join('、')}`))
                      : null,
                    skill.missingRequires?.length
                      ? h('div', { className: 'qa-note', 'data-tone': 'warn', style: { marginTop: 8 } }, `缺依赖：${skill.missingRequires.join('、')}`)
                      : null,
                    skill.lastError
                      ? h('pre', { className: 'qa-trace-code', style: { marginTop: 8 } }, String(skill.lastError))
                      : null,
                    fields.length > 0
                      ? h('div', { style: { marginTop: 10 } },
                          h('div', { className: 'qa-hint2' }, '这个技能有设置项，改完点保存。'),
                          h(SchemaForm, {
                            schema,
                            value: draftOf(skill),
                            onChange: (key, next) => edit(skill, key, next),
                          }),
                          h('div', { className: 'qa-inline' },
                            h('button', {
                              type: 'button', className: 'qa-btn', 'data-primary': 'true',
                              disabled: !dirty || busy === skill.id,
                              onClick: () => void saveSettings(skill),
                            }, dirty ? '保存设置（有改动）' : '保存设置'),
                            dirty
                              ? h('button', {
                                  type: 'button', className: 'qa-btn',
                                  onClick: () => setForms((current) => {
                                    const next = { ...current }
                                    delete next[skill.id]
                                    return next
                                  }),
                                }, '还原')
                              : null))
                      : h('div', { className: 'qa-hint2', style: { marginTop: 10 } }, '这个技能没有可改的设置项。'))
                : null)
          })),

        h(Pane, { title: '能力（capabilities）', note: '同一个能力可能有多个技能在提供，这里看谁真正可用。' },
          caps.length === 0
            ? h('div', { className: 'qa-hint2' }, capabilities.loading ? t('loading') : '没有能力信息。')
            : caps.map((cap) => h('div', { key: cap.name, className: 'qa-prov' },
                h('div', { className: 'qa-prov-h' },
                  h('span', { className: 'qa-skill-n' }, String(cap.name)),
                  h(Pill, { tone: cap.available ? 'ok' : 'warn' }, cap.available ? '可用' : '不可用'),
                  cap.reason ? h('span', { className: 'qa-hint2' }, String(cap.reason)) : null),
                h('div', { className: 'qa-chips', style: { marginTop: 8 } },
                  (cap.providers ?? []).map((provider) => h('span', {
                    key: provider.skillId, className: 'qa-chip',
                    title: provider.reason ?? '',
                  }, `${provider.skillId}${provider.usable ? ' ✓' : provider.active ? ' ·' : ' ✕'}`)))))),

        h(Pane, { title: '工具可用性', note: 'enabled=false 的那一行通常就是提示词里被藏掉的工具。' },
          availability.loading
            ? h('div', { className: 'qa-note' }, t('loading'))
            : h(AutoTable, { rows: tools, t, prefer: ['id', 'category', 'skillId', 'enabled', 'code', 'reason'] })),

        uninstalled.length > 0
          ? h(Pane, { title: `未安装残留（${uninstalled.length}）`, note: '卸载技能后留下的目录，清理只删这些残留。' },
              h('div', { className: 'qa-chips' },
                uninstalled.map((item) => h('span', { key: String(item.id ?? item), className: 'qa-chip' },
                  String(item.id ?? item)))),
              h('button', {
                type: 'button', className: 'qa-btn', 'data-danger': 'true',
                onClick: () => void act('清理残留', '/api/skills/cleanup', { ids: uninstalled.map((item) => String(item.id ?? item)) }),
              }, '清理这些残留'))
          : null,
      )
    }

    function toneFor(state) {
      if (state === 'active' || state === 'enabled') return 'ok'
      if (state === 'loadError') return 'bad'
      return 'warn'
    }

    /* ── system ────────────────────────────────────────────────────────── */

    function SystemPage({ host, t }) {
      const { state } = host
      const config = useApi('/api/config')
      const [raw, setRaw] = useState(null)
      const [word, setWord] = useState('')
      const [note, setNote] = useState('')
      const [failure, setFailure] = useState('')
      const text = raw ?? (config.data === null ? '' : JSON.stringify(config.data, null, 2))

      const writeConfig = async () => {
        setFailure('')
        setNote('')
        try {
          const parsed = JSON.parse(text)
          /* The GET side masks every secret and adds read-only flags; posting the
             whole object back would write `hasApiKey`/`hasAccessToken` into
             config.json and confuse the core's own detection. Drop them. */
          for (const key of ['hasApiKey', 'hasKey', 'hasAccessToken', 'hasHttpAccessToken', 'apiKeyFrom', 'source']) {
            delete parsed?.[key]
          }
          if (parsed?.snowluma && typeof parsed.snowluma === 'object') {
            delete parsed.snowluma.hasAccessToken
            delete parsed.snowluma.hasHttpAccessToken
          }
          if (parsed?.api && typeof parsed.api === 'object') delete parsed.api.hasApiKey
          await call('/api/config', 'POST', parsed)
          setRaw(null)
          setNote(t('saveOk'))
          await config.reload()
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }

      const doReset = async () => {
        if (word.trim().toUpperCase() !== 'RESET') {
          setFailure(t('resetHint'))
          return
        }
        setFailure('')
        try {
          await call('/api/reset-data', 'POST', {}, { confirm: true })
          setNote('已重置')
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }

      return h('div', null,
        h(Pane, { title: '运行环境' },
          h(AutoKv, {
            value: {
              version: state?.version ?? '',
              port: state?.port ?? '',
              pid: state?.pid ?? '',
              dataDir: state?.dataDir ?? '',
              startedAt: state?.startedAt ? new Date(state.startedAt).toLocaleString() : '',
            },
          })),
        h('div', { className: 'qa-row' },
          h('button', {
            type: 'button', className: 'qa-btn',
            onClick: () => void call('/api/open-data-dir', 'POST', {}).catch((error) => setFailure(String(error?.message ?? error))),
          }, '打开数据目录'),
          h('button', {
            type: 'button', className: 'qa-btn',
            onClick: async () => {
              try { setNote(JSON.stringify(await call('/api/update-check'), null, 2).slice(0, 1200)) } catch (error) { setFailure(String(error?.message ?? error)) }
            },
          }, t('checkUpdate'))),
        note ? h('div', { className: 'qa-note', 'data-tone': 'ok' }, note) : null,
        failure ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, failure) : null,
        h(Pane, { title: t('rawConfig'), note: '整份写回会覆盖项目 config.json（深合并由核心自己做）。' },
          config.loading ? h('div', { className: 'qa-note' }, t('loading')) : null,
          h('textarea', {
            className: 'qa-area', style: { minHeight: 280 }, value: text,
            onChange: (event) => setRaw(event.target.value),
          }),
          h('div', { className: 'qa-row' },
            h('button', { type: 'button', className: 'qa-btn', 'data-primary': 'true', onClick: () => void writeConfig() }, t('apply')),
            h('button', { type: 'button', className: 'qa-btn', onClick: () => setRaw(null) }, '还原'))),
        h(Pane, { title: t('reset'), note: t('resetHint') },
          h('div', { className: 'qa-bar' },
            h('input', {
              className: 'qa-input', placeholder: 'RESET', value: word,
              onChange: (event) => setWord(event.target.value),
            }),
            h('button', { type: 'button', className: 'qa-btn', 'data-danger': 'true', onClick: () => void doReset() }, t('reset')))),
      )
    }

    /* ── surfaces ──────────────────────────────────────────────────────── */

    function Page({ t }) {
      const host = useHostState(2500)
      const [tab, setTab] = useState('overview')
      const tabs = ['overview', 'watch', 'sessions', 'archive', 'memory', 'usage', 'persona', 'models', 'skills', 'config', 'system']
      return h(
        'div',
        { className: 'qa-page' },
        h(
          'div',
          { className: 'qa-head' },
          h('div', null,
            h('h1', { className: 'qa-title' }, t('row.title')),
            h('p', { className: 'qa-sub' }, t('row.sub'))),
          h('div', { className: 'qa-head-right' },
            h('button', { type: 'button', className: 'qa-btn', onClick: () => void host.reload() }, t('refresh'))),
        ),
        host.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, host.error) : null,
        h('div', { className: 'qa-tabs' }, tabs.map((item) =>
          h('button', {
            key: item,
            type: 'button',
            className: 'qa-tab',
            'data-on': tab === item ? 'true' : 'false',
            onClick: () => setTab(item),
          }, t('tab.' + item)),
        )),
        tab === 'overview' ? h(Overview, { host, t }) : null,
        tab === 'watch' ? h(Watch, { host, t }) : null,
        tab === 'sessions' ? h(SessionsPage, { host, t }) : null,
        tab === 'archive' ? h(ArchivePage, { host, t }) : null,
        tab === 'memory' ? h(MemoryPage, { host, t }) : null,
        tab === 'usage' ? h(UsagePage, { host, t }) : null,
        tab === 'persona' ? h(PersonaPage, { host, t }) : null,
        tab === 'models' ? h(ModelsPage, { host, t }) : null,
        tab === 'skills' ? h(SkillsPage, { host, t }) : null,
        tab === 'config' ? h(Config, { host, t }) : null,
        tab === 'system' ? h(SystemPage, { host, t }) : null,
      )
    }

    /** Settings section: the same switch, without the page's heavy tabs. */
    function Section({ t }) {
      const host = useHostState(3000)
      const { state, run, busy } = host
      const running = state?.running === true
      return h(
        'div',
        { className: 'qa-page', style: { padding: '4px 2px 18px', maxWidth: '100%' } },
        h('p', { className: 'qa-sub', style: { marginBottom: 14 } }, t('row.sub')),
        h(StatusCards, { state, t }),
        h('div', { className: 'qa-row' },
          h('button', {
            type: 'button',
            className: 'qa-btn',
            'data-primary': 'true',
            disabled: running || busy !== '',
            onClick: () => run('start', async () => {
              const result = await post('/start', { force: false })
              if (!result.ok) throw new Error(result.error ?? '启动失败')
            }),
          }, t('start')),
          h('button', {
            type: 'button',
            className: 'qa-btn',
            'data-danger': 'true',
            disabled: !running || busy !== '',
            onClick: () => run('stop', async () => {
              const result = await post('/stop', {})
              if (!result.ok) throw new Error(result.error ?? '停止失败')
            }),
          }, t('stop')),
        ),
        host.error ? h('div', { className: 'qa-note', 'data-tone': 'bad' }, host.error) : null,
        state?.conflict?.surfcore === true ? h('div', { className: 'qa-note', 'data-tone': 'warn' }, t('conflict')) : null,
      )
    }

    function RowIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h('svg', {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        'data-dsh-panel-entry': ROW_ID,
        style: { display: 'block' },
      },
        h('path', { d: 'M2.2 4.2a2 2 0 0 1 2-2h7.6a2 2 0 0 1 2 2v5.2a2 2 0 0 1-2 2H7.1L4 13.8v-2.4H4.2a2 2 0 0 1-2-2z' }),
        h('circle', { cx: 5.7, cy: 6.8, r: 0.75, fill: 'currentColor', strokeWidth: 0 }),
        h('circle', { cx: 8, cy: 6.8, r: 0.75, fill: 'currentColor', strokeWidth: 0 }),
        h('circle', { cx: 10.3, cy: 6.8, r: 0.75, fill: 'currentColor', strokeWidth: 0 }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        /* Test hook: never set in the app, only by qa-client-test.mjs. */
        if (typeof window !== 'undefined' && window.__QQAGENT_TEST__ === true) {
          window.__qqagent_pages = { Overview, Watch, SessionsPage, ArchivePage, MemoryPage, UsagePage, PersonaPage, ModelsPage, SkillsPage, Config, SystemPage, Tests, Section, SessionDetail, TraceList }
        }
        ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'qqagent: copy')
        const t = ctx.locale.bind(NS)

        /* The browser tab service belongs to another plugin, so it may appear
         *  after us: look it up now, then keep looking until it shows up. */
        const grabShellBrowser = () => {
          const accept = (candidate) => {
            if (candidate && typeof candidate.openTab === 'function') {
              SHELL.sidebarRight = candidate
              return true
            }
            return false
          }
          try {
            if (accept(ctx.sidebarRight)) return true
          } catch {
            /* not on this context */
          }
          for (const accessor of ['get', 'getService']) {
            try {
              const fn = typeof ctx[accessor] === 'function' ? ctx[accessor] : null
              if (fn && accept(fn.call(ctx, 'sidebarRight'))) return true
            } catch {
              /* accessor does not exist on this context */
            }
          }
          try {
            const reflect = ctx.reflect
            if (reflect && typeof reflect.get === 'function' && accept(reflect.get('sidebarRight'))) return true
          } catch {
            /* no reflection */
          }
          return false
        }
        if (!grabShellBrowser()) {
          ctx.effect(() => {
            const timer = setInterval(() => {
              if (grabShellBrowser()) clearInterval(timer)
            }, 2000)
            /* Never hold the process open for this lookup alone. */
            if (typeof timer.unref === 'function') timer.unref()
            return () => clearInterval(timer)
          }, 'qqagent: shell browser')
        }

        ctx.effect(() => {
          const style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = CSS
          ;(document.head || document.documentElement).appendChild(style)
          return () => style.remove()
        }, 'qqagent: styles')

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({
            name: 'sidebar.panellist',
            id: ROW_ID,
            order: ORDER,
            label: () => t('entry.label'),
          }, RowIcon),
        )

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: ROW_ID }, () => h(Page, { t })),
        )

        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({
            name: 'settings.section',
            id: ROW_ID,
            order: 40,
            label: () => t('nav.label'),
          }, () => h(Section, { t })),
        )
      },
    }
  },
})
