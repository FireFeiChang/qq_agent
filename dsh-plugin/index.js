/**
 * Host half of @local/dsh-qqagent.
 *
 * The QQ-agent project is an Electron app whose whole brain lives in its core
 * layer: src/app.js spawns the portable QQ and SnowLuma, owns the OneBot
 * connection, the orchestrator and the HTTP API.
 * `node src/server.js` is therefore the project's own headless entry point —
 * createApp() then app.start() — and the Electron shell only adds the window
 * and the tray.
 *
 * This plugin owns that headless process: it starts it, watches it, stops it,
 * and republishes the core's private HTTP API at /dsh-qqagent/* so the DSH page
 * (a different origin from 127.0.0.1:3210) can read and drive it without an
 * iframe. Nothing of the project is copied or rewritten: its data/ directory,
 * config.json and memory stay exactly where the project keeps them.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const inject = ['webServer']

/** All routes of this plugin live under one prefix. */
const PREFIX = '/dsh-qqagent'
const LOG_LIMIT = 500
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
// 默认假定插件与 QQ Agent 原版同级：<repo>/dsh-plugin 与 <repo>/original。
// 也可用环境变量 QQ_AGENT_PROJECT_DIR / QQ_AGENT_DATA_DIR 覆盖，或写进 cordis 配置。
const DEFAULT_PROJECT_DIR = process.env.QQ_AGENT_PROJECT_DIR || path.resolve(PLUGIN_DIR, '..', 'original')
const DEFAULT_DATA_DIR = process.env.QQ_AGENT_DATA_DIR || path.join(DEFAULT_PROJECT_DIR, 'data')

/** The core retries 3210..3219 on EADDRINUSE, so the port is never assumed. */
const PORT_SPAN = 10

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function json(res, code, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function isLoopback(req) {
  const address = String(req.socket?.remoteAddress ?? '')
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/** Cross-site requests must be refused even when they carry no Origin header
 *  (old clients, `<form>` quirks). Browsers always attach Sec-Fetch-Site, so a
 *  same-origin page is recognised positively instead of by absence. */
function sameOrigin(req) {
  const origin = String(req.headers.origin ?? '')
  const host = String(req.headers.host ?? '')
  if (origin !== '') {
    try {
      return new URL(origin).host === host
    } catch {
      return false
    }
  }
  const site = String(req.headers['sec-fetch-site'] ?? '')
  if (site === '') return true /* curl / node / our own tests: no browser involved */
  return site === 'same-origin' || site === 'none'
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 4 * 1024 * 1024) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** Plain HTTP call into the core, without Origin/Referer so its origin gate
 *  accepts us (it allows callers that carry no origin information at all). */
function coreRequest(port, { method = 'GET', path: requestPath, body, token, timeout = 8000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body)
    const headers = { host: `127.0.0.1:${port}`, accept: 'application/json' }
    if (payload !== null) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = Buffer.byteLength(payload)
    }
    if (token) headers['x-console-token'] = token
    const request = http.request(
      { host: '127.0.0.1', port, path: requestPath, method, headers, timeout },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed = null
          try {
            parsed = text === '' ? null : JSON.parse(text)
          } catch {
            parsed = null
          }
          resolve({ status: response.statusCode ?? 0, json: parsed, text })
        })
      },
    )
    request.on('timeout', () => request.destroy(new Error('QQ-agent 响应超时')))
    request.on('error', reject)
    if (payload !== null) request.write(payload)
    request.end()
  })
}

export function apply(ctx, config) {
  const cfg = {
    projectDir: DEFAULT_PROJECT_DIR,
    dataDir: DEFAULT_DATA_DIR,
    autoStart: false,
    stopWithHost: true,
    ...(config !== null && typeof config === 'object' ? config : {}),
  }
  const projectDir = path.resolve(String(cfg.projectDir))
  /* Data lives outside the code tree by default, so updating or moving the
     project never touches sessions, memory, stickers or the token ledger. */
  const dataDir = cfg.dataDir === undefined || cfg.dataDir === null || cfg.dataDir === ''
    ? path.join(projectDir, 'data')
    : path.resolve(String(cfg.dataDir))
  const configFile = path.join(dataDir, 'config.json')
  const lockFile = path.join(dataDir, 'qq-agent.lock')
  const coreEntry = path.join(projectDir, 'src', 'server.js')

  const state = {
    child: null,
    pid: null,
    port: null,
    external: false,
    phase: 'stopped',
    startedAt: 0,
    lastError: '',
    exit: null,
    logs: [],
    starting: false,
    stopping: false,
  }

  /* ── project introspection ───────────────────────────────────────────── */

  /* config.json is ~97 KB and /state is polled every 2.5 s; parsing it twice per
     poll showed up as steady CPU. Cache on mtime instead. */
  const configCache = { mtime: -1, value: null }

  function readProjectConfig() {
    try {
      const mtime = fs.statSync(configFile).mtimeMs
      if (configCache.mtime === mtime) return configCache.value
      const value = JSON.parse(fs.readFileSync(configFile, 'utf8'))
      configCache.mtime = mtime
      configCache.value = value
      return value
    } catch {
      return null
    }
  }

  function consoleToken() {
    const projectConfig = readProjectConfig()
    return String(projectConfig?.server?.token ?? '')
  }

  function basePort() {
    const projectConfig = readProjectConfig()
    const declared = Number(projectConfig?.server?.port)
    return Number.isFinite(declared) && declared > 0 ? declared : 3210
  }

  function pushLog(chunk, source) {
    const text = String(chunk ?? '')
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trimEnd()
      if (trimmed === '') continue
      state.logs.push({ at: Date.now(), source, line: trimmed })
    }
    if (state.logs.length > LOG_LIMIT) state.logs.splice(0, state.logs.length - LOG_LIMIT)
  }

  function pidAlive(pid) {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return error?.code === 'EPERM'
    }
  }

  function lockInfo(dir) {
    const target = typeof dir === 'string' && dir !== '' ? path.join(dir, 'qq-agent.lock') : lockFile
    try {
      const pid = Number(String(fs.readFileSync(target, 'utf8')).trim())
      if (!Number.isFinite(pid) || pid <= 0) return { pid: null, alive: false }
      return { pid, alive: pidAlive(pid) }
    } catch {
      return { pid: null, alive: false }
    }
  }

  /** The instance's own lock, wherever its data dir actually is (a core started
   *  with QQ_AGENT_DATA_DIR keeps its lock somewhere else entirely). */
  function pidFromStatus(status) {
    if (status === null || status === undefined) return null
    const reported = typeof status.dataDir === 'string' && status.dataDir !== '' ? status.dataDir : null
    if (reported === null) return null
    const lock = lockInfo(reported)
    return lock.alive ? lock.pid : null
  }

  /** Whoever is listening on that port — the only way to reach a core we did not
   *  spawn (its own /api/status deliberately does not expose its pid). */
  function pidForPort(port) {
    try {
      const result = spawnSync('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 8000, encoding: 'utf8' })
      const text = String(result.stdout ?? '')
      for (const line of text.split(/\r?\n/)) {
        const match = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i)
        if (match === null) continue
        if (Number(match[1]) === port) return Number(match[2])
      }
      return null
    } catch {
      return null
    }
  }

  /** Probe one port for a live core. Returns its /api/status or null. */
  async function probe(port) {
    try {
      const response = await coreRequest(port, { path: '/api/status', token: consoleToken(), timeout: 1200 })
      if (response.status === 200 && response.json && typeof response.json === 'object') return response.json
      return null
    } catch {
      return null
    }
  }

  /** Find a running core anywhere in its port window. */
  async function findRunning() {
    const from = basePort()
    for (let port = from; port < from + PORT_SPAN; port += 1) {
      const status = await probe(port)
      if (status !== null) return { port, status }
    }
    return null
  }

  /** SurfCore's bridge listens on 3100 and would answer the same QQ account
   *  through the same SnowLuma, so starting both means double replies. */  async function surfcoreRunning() {
    try {
      const response = await coreRequest(3100, { path: '/api/health', timeout: 700 })
      return response.status < 500
    } catch {
      return false
    }
  }

  function resolveNode() {
    const candidates = [
      process.env.DSH_QQAGENT_NODE,
      path.join(process.resourcesPath ?? '', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'),
      path.join(path.dirname(process.execPath), 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'),
      path.join(path.dirname(process.execPath), 'resources', 'runtime', 'x64', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'),
      path.join(projectDir, 'snowluma', 'node.exe'),
    ].filter((item) => typeof item === 'string' && item !== '')
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate
      } catch {
        /* ignore */
      }
    }
    return null
  }

  /* ── lifecycle ───────────────────────────────────────────────────────── */

  async function waitForCore(timeoutMs) {
    const deadline = Date.now() + timeoutMs
    const from = basePort()
    while (Date.now() < deadline) {
      for (let port = from; port < from + PORT_SPAN; port += 1) {
        const status = await probe(port)
        if (status !== null) return { port, status }
      }
      await delay(700)
    }
    return null
  }

  /** What that PID actually is. A stale lock file plus Windows PID reuse would
   *  otherwise let us `taskkill /T /F` a stranger's process tree. */
  function processIdentity(pid) {
    const info = { exe: '', command: '' }
    try {
      const list = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        windowsHide: true,
        timeout: 4000,
        encoding: 'utf8',
      })
      const line = String(list.stdout ?? '').trim().split(/\r?\n/)[0] ?? ''
      // "node.exe","1234","Console","1","98,712 K"
      const match = line.match(/^"([^"]+)"/)
      if (match !== null) info.exe = match[1]
    } catch {
      /* tasklist unavailable */
    }
    try {
      const wmic = spawnSync('wmic', ['process', 'where', `processid=${pid}`, 'get', 'commandline', '/value'], {
        windowsHide: true,
        timeout: 4000,
        encoding: 'utf8',
      })
      const match = String(wmic.stdout ?? '').match(/CommandLine=(.+)/)
      if (match !== null) info.command = match[1].trim()
    } catch {
      /* wmic is gone on new Windows builds; the exe name is enough */
    }
    return info
  }

  /** True when the PID looks like a QQ-agent core (`node.exe … server.js`).
   *  Returns 'core' | 'other' | 'unknown'. Only 'other' blocks a kill: a
   *  sandboxed host may be unable to enumerate processes at all, and refusing
   *  every stop in that case would be worse than the risk we are guarding. */
  function verifyCorePid(pid) {
    const info = processIdentity(pid)
    if (info.exe === '') return 'unknown'
    if (info.exe.toLowerCase() !== 'node.exe') return 'other'
    if (info.command === '') return 'core'
    return /src[\\/]server\.js|server\.js/i.test(info.command) ? 'core' : 'other'
  }

  function killTree(pid) {
    if (!Number.isFinite(pid) || pid <= 0) return false
    const verdict = verifyCorePid(pid)
    if (verdict === 'other') {
      pushLog(`跳过 PID ${pid}：它看起来不是 QQ-agent 的核心进程`, 'plugin')
      return false
    }
    if (verdict === 'unknown') {
      pushLog(`无法确认 PID ${pid} 的进程名，按核心处理`, 'plugin')
    }
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 })
    } catch {
      /* taskkill unavailable — fall back to the process handle below */
    }
    if (pidAlive(pid)) {
      /* taskkill can be refused (another user's process, a hardened host);
         a direct signal still ends a process we own. */
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* ignore */
      }
    }
    return !pidAlive(pid)
  }

  async function startCore(force) {
    if (state.starting) return { ok: false, error: '正在启动中，请稍候' }
    if (state.child !== null) return { ok: false, error: '已由本插件启动并在运行' }

    const existing = await findRunning()
    if (existing !== null) {
      state.port = existing.port
      state.external = true
      state.phase = 'ready'
      /* An instance someone else started: take its pid from the port owner so a
         later stop can end it, instead of guessing from the lock file. */
      const ownLock = lockInfo()
      state.pid = (ownLock.alive ? ownLock.pid : null) ?? pidFromStatus(existing.status) ?? pidForPort(existing.port)
      return { ok: true, adopted: true, port: existing.port }
    }

    if (!fs.existsSync(coreEntry)) {
      return { ok: false, error: `找不到 ${coreEntry}，请检查 projectDir 配置` }
    }

    if (await surfcoreRunning()) {
      if (force !== true) {
        return {
          ok: false,
          conflict: 'surfcore',
          error: 'SurfCore 的桥接正在 :3100 运行，它也连着同一个 SnowLuma。两边同时起会让同一条消息被回复两遍。',
        }
      }
      pushLog('已忽略 SurfCore 冲突（force）', 'plugin')
    }

    const nodeExe = resolveNode()
    if (nodeExe === null) return { ok: false, error: '找不到可用的 node.exe' }
    pushLog(`启动：${nodeExe} ${coreEntry}`, 'plugin')

    state.starting = true
    state.phase = 'starting'
    state.external = false
    state.lastError = ''
    state.exit = null
    state.startedAt = Date.now()

    let child
    try {
      child = spawn(nodeExe, ['src/server.js'], {
        cwd: projectDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', QQ_AGENT_DATA_DIR: dataDir },
      })
    } catch (error) {
      state.starting = false
      state.phase = 'stopped'
      state.lastError = String(error?.message ?? error)
      return { ok: false, error: state.lastError }
    }

    state.child = child
    state.pid = child.pid ?? null

    child.stdout?.on('data', (chunk) => pushLog(chunk, 'out'))
    child.stderr?.on('data', (chunk) => pushLog(chunk, 'err'))
    child.on('error', (error) => {
      state.lastError = String(error?.message ?? error)
      pushLog(`进程错误：${state.lastError}`, 'plugin')
    })
    child.on('exit', (code, signal) => {
      state.child = null
      const pid = state.pid
      state.pid = null
      state.port = null
      state.starting = false
      state.phase = 'stopped'
      state.exit = { code, signal, at: Date.now() }
      if (code !== 0 && code !== null) {
        const lock = lockInfo()
        if (lock.alive) {
          state.lastError = `已有实例在运行（PID ${lock.pid}），本次启动退出`
        } else {
          state.lastError = `核心进程退出，代码 ${code}`
        }
        pushLog(state.lastError, 'plugin')
      }
      void pid
    })

    const found = await waitForCore(90000)
    state.starting = false
    if (found === null) {
      const exit = state.exit
      const lock = lockInfo()
      state.phase = 'failed'
      state.lastError = lock.alive
        ? `已有实例在运行（PID ${lock.pid}）`
        : exit !== null
          ? `启动失败：核心进程退出（代码 ${exit.code ?? exit.signal}）`
          : '启动超时：5 分钟内没有等到 /api/status 响应'
      pushLog(state.lastError, 'plugin')
      return { ok: false, error: state.lastError, log: state.logs.slice(-12) }
    }

    state.port = found.port
    state.phase = 'ready'
    pushLog(`核心已就绪，端口 ${found.port}`, 'plugin')
    return { ok: true, port: found.port, status: found.status }
  }

  async function stopCore() {
    if (state.stopping) return { ok: false, error: '正在停止中' }
    state.stopping = true
    try {
      const port = state.port ?? (await findRunning())?.port ?? null
      const token = consoleToken()
      if (port !== null) {
        /* Ask the core to take its own children down first, so SnowLuma and the
           portable QQ exit through their own cleanup instead of being killed. */
        try {
          await coreRequest(port, { method: 'POST', path: '/api/qq-portable/stop', body: {}, token, timeout: 8000 })
        } catch {
          /* ignore */
        }
        try {
          await coreRequest(port, { method: 'POST', path: '/api/snowluma/stop', body: {}, token, timeout: 8000 })
        } catch {
          /* ignore */
        }
        await delay(600)
      }

      /* Only a PID we can attribute to this instance: the child we spawned, our
         own data-dir lock, or the lock that the running core itself reports.
         Never "whoever happens to listen on the port" — that may be a second
         instance the user keeps for another QQ account. */
      const ownLock = lockInfo().alive ? lockInfo().pid : null
      const pid = state.pid ?? ownLock ?? (port !== null ? pidFromStatus(await probe(port)) : null)
      if (pid === null) {
        return {
          ok: false,
          error:
            port === null
              ? '没有在运行的核心进程'
              : `核心在 :${port} 上运行，但拿不到它的 PID（它可能用了独立的数据目录），请手动结束该进程`,
        }
      }
      const killed = killTree(pid)
      await delay(900)

      const stillUp = port !== null ? await probe(port) : null
      state.child = null
      state.pid = null
      state.port = stillUp !== null ? port : null
      state.external = false
      state.phase = 'stopped'
      state.starting = false
      pushLog(`已停止（PID ${pid}）`, 'plugin')
      if (stillUp !== null) {
        return { ok: false, pid, error: `已请求结束 PID ${pid}，但 :${port} 仍在响应` }
      }
      return { ok: true, pid }
    } finally {
      state.stopping = false
    }
  }

  /* ── state snapshot ──────────────────────────────────────────────────── */

  async function snapshot() {
    const projectConfig = readProjectConfig()
    const lock = lockInfo()
    let status = null
    let port = state.port
    if (port === null) {
      const running = await findRunning()
      if (running !== null) {
        port = running.port
        status = running.status
      }
    } else {
      status = await probe(port)
      if (status === null) port = null
    }

    state.port = port

    const phase = (() => {
      if (state.starting) return 'starting'
      if (port === null) return state.exit !== null ? 'failed' : 'stopped'
      if (status === null) return 'unknown'
      const snowluma = status.snowluma ?? {}
      const onebot = status.onebot ?? {}
      if (snowluma.running !== true) return 'snowluma'
      if (onebot.connected !== true) return 'onebot'
      return 'ready'
    })()

    return {
      ok: true,
      projectDir,
      dataDir,
      installed: fs.existsSync(coreEntry),
      configured: projectConfig !== null,
      running: port !== null,
      managed: state.child !== null,
      external: port !== null && state.child === null,
      port,
      pid: state.pid ?? (lock.alive ? lock.pid : port !== null ? pidFromStatus(status) ?? pidForPort(port) : null),
      phase,
      startedAt: state.startedAt,
      lastError: state.lastError,
      exit: state.exit,
      lock,
      version: String(projectConfig?.version ?? ''),
      status,
      conflict: { surfcore: await surfcoreRunning() },
      logs: state.logs.slice(-40),
    }
  }

  /* ── routes ──────────────────────────────────────────────────────────── */

  function route(req, res, pathname, search) {
    if (!isLoopback(req)) {
      json(res, 403, { ok: false, error: '只接受本机回环访问' })
      return
    }
    if (!sameOrigin(req)) {
      json(res, 403, { ok: false, error: '跨站请求被拒绝' })
      return
    }

    const action = pathname.slice(PREFIX.length) || '/'

    if (action === '/state' && req.method === 'GET') {
      snapshot().then(
        (payload) => json(res, 200, payload),
        (error) => json(res, 500, { ok: false, error: String(error?.message ?? error) }),
      )
      return
    }

    if (action === '/start' && req.method === 'POST') {
      readBody(req)
        .then((body) => startCore(body?.force === true))
        .then(
          (result) => json(res, result.ok ? 200 : 409, result),
          (error) => json(res, 500, { ok: false, error: String(error?.message ?? error) }),
        )
      return
    }

    if (action === '/stop' && req.method === 'POST') {
      stopCore().then(
        (result) => json(res, 200, result),
        (error) => json(res, 500, { ok: false, error: String(error?.message ?? error) }),
      )
      return
    }

    /* Generic pass-through so the page can use the core's own API verbatim. */
    if (action === '/call' && req.method === 'POST') {
      readBody(req)
        .then(async (body) => {
          const target = String(body?.path ?? '')
          if (!target.startsWith('/api/')) {
            json(res, 400, { ok: false, error: '只能调用 /api/ 下的接口' })
            return
          }
          const port = state.port ?? (await findRunning())?.port ?? null
          if (port === null) {
            json(res, 409, { ok: false, error: '核心没有在运行' })
            return
          }
          state.port = port
          const wanted = String(body?.method ?? 'GET').toUpperCase()
          const method = ['GET', 'POST', 'PUT', 'DELETE'].includes(wanted) ? wanted : 'GET'
          /* Destructive endpoints need an explicit flag from the caller. The page
             already asks the user; this stops a stray same-origin script from
             wiping the data directory on its own. */
          const destructive =
            target === '/api/reset-data' ||
            (method === 'DELETE' &&
              (target.startsWith('/api/sessions') || target.startsWith('/api/memory-files')))
          if (destructive && body?.confirm !== true) {
            json(res, 400, { ok: false, error: '这个操作会删除数据，需要 confirm: true' })
            return
          }
          const response = await coreRequest(port, {
            method,
            path: target,
            body: body?.body,
            token: consoleToken(),
            timeout: 120000,
          })
          json(res, response.status === 0 ? 502 : response.status, {
            ok: response.status >= 200 && response.status < 300,
            status: response.status,
            data: response.json,
            text: response.json === null ? response.text.slice(0, 4000) : undefined,
          })
        })
        .catch((error) => json(res, 500, { ok: false, error: String(error?.message ?? error) }))
      return
    }

    /* SSE relay: the core pushes named events, the page consumes them. The port
       is resolved first: after a plugin reload the core is often still running
       and only `state.port` was lost. */
    if (action === '/events' && req.method === 'GET') {
      const locate = state.port !== null ? Promise.resolve(state.port) : findRunning().then((found) => found?.port ?? null)
      locate
        .then((port) => {
          if (port === null) {
            json(res, 409, { ok: false, error: '核心没有在运行' })
            return
          }
          state.port = port
          const token = consoleToken()
          const headers = { host: `127.0.0.1:${port}`, accept: 'text/event-stream' }
          if (token) headers['x-console-token'] = token
          const upstream = http.request(
            { host: '127.0.0.1', port, path: '/api/events', method: 'GET', headers },
            (response) => {
              res.writeHead(response.statusCode ?? 200, {
                'content-type': 'text/event-stream; charset=utf-8',
                'cache-control': 'no-cache',
                connection: 'keep-alive',
                'x-accel-buffering': 'no',
              })
              response.pipe(res)
            },
          )
          upstream.on('error', () => {
            if (!res.headersSent) json(res, 502, { ok: false, error: 'SSE 上游不可用' })
            else res.end()
          })
          req.on('close', () => upstream.destroy())
          upstream.end()
        })
        .catch((error) => {
          if (!res.headersSent) json(res, 500, { ok: false, error: String(error?.message ?? error) })
          else res.end()
        })
      return
    }

    void search
    json(res, 404, { ok: false, error: `未知接口 ${pathname}` })
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: PREFIX,
        handler: (req, res, ...rest) => {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1')
          try {
            route(req, res, url.pathname, url.search)
          } catch (error) {
            try {
              json(res, 500, { ok: false, error: String(error?.message ?? error) })
            } catch {
              /* ignore */
            }
          }
          void rest
        },
      }),
    'qqagent: http routes',
  )

  /* Stopping the whole tree on host shutdown matters: an orphaned core keeps
     the data/qq-agent.lock and would answer the same QQ account twice. */
  if (cfg.stopWithHost !== false) {
    ctx.effect(() => {
      const onExit = () => {
        const pid = state.pid ?? lockInfo().pid
        if (pid !== null) killTree(pid)
      }
      process.on('exit', onExit)
      return () => {
        process.off('exit', onExit)
        /* Handed back to the loader: if it does not await disposers the promise
           still settles, and a failure cannot become an unhandled rejection. */
        return stopCore().then(
          () => undefined,
          () => undefined,
        )
      }
    }, 'qqagent: stop with host')
  }

  if (cfg.autoStart === true) {
    ctx.effect(() => {
      const timer = setTimeout(() => {
        void startCore(false).catch((error) => pushLog(`自动启动失败：${error?.message ?? error}`, 'plugin'))
      }, 4000)
      return () => clearTimeout(timer)
    }, 'qqagent: auto start')
  }

  pushLog(`插件已加载，projectDir=${projectDir} autoStart=${cfg.autoStart === true}`, 'plugin')
}
