// The router: an HTTP proxy that only understands CONNECT. Hosts in `intercept` get their TLS
// terminated here with our leaf certificate and their requests forwarded to the real host;
// everything else is a blind tunnel. Phase 1 forwards every model call to Anthropic unchanged and
// logs it; routing to other providers plugs in at `route()`.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { ensureDirs, loadConfig, paths } from './config.js'
import { line, logRequest } from './log.js'
import { CLI_BOOTSTRAP, decode, injectCli, injectPicker, isPickerPath, routedModels } from './bootstrap.js'
import { ModelCatalog } from './catalog.js'
import { ChatGptAdapter } from './providers/chatgpt/adapter.js'
import { forAnthropic, toClaude, transient } from './fallback.js'
import { THREAD_UNSUPPORTED, continuesTranslatedTurn, decide, threadDecision } from './routing.js'
import { UsageTap, addUsage } from './usage.js'
import { QuotaBook, claudeQuota, codexFromHeaders, codexFromRpc } from './quota.js'
import { webSearchMessage, webSearchQuery, webSearchSse } from './websearch.js'

export const VERSION = '0.3.0'

ensureDirs()
const config = loadConfig()
const catalog = new ModelCatalog(paths.home, config.chatgpt, line)
const cfg = { ...config, get chatgpt() { return catalog.current } }
const picker = cfg.picker || fs.existsSync(path.join(paths.home, 'connection-desktop.json'))
const secureContext = tls.createSecureContext({
  key: fs.readFileSync(paths.leafKey),
  cert: fs.readFileSync(paths.leafCert, 'utf8') + fs.readFileSync(paths.caCert, 'utf8'),
})
const upstreamAgent = new https.Agent({ keepAlive: true, maxSockets: 128, keepAliveMsecs: 30000 })
const chatgpt = new ChatGptAdapter(cfg.chatgpt, line)
const quotas = new QuotaBook(path.join(paths.home, 'quota.json'))
chatgpt.onQuota = (snapshot) => quotas.set('codex', codexFromHeaders(snapshot))
// Codex limits move without a call through Eddy (the Codex app, other tools), so they are read
// again from Codex's app-server when stale; at most every five minutes, never blocking a reply.
const CODEX_QUOTA_EVERY_MS = 5 * 60 * 1000
let codexQuotaAsked = 0
function refreshCodexQuota() {
  const now = Date.now()
  if (now - codexQuotaAsked < CODEX_QUOTA_EVERY_MS || quotas.ageMs('codex', now) < CODEX_QUOTA_EVERY_MS) return
  codexQuotaAsked = now
  chatgpt.accounts.rateLimits().then((result) => quotas.set('codex', codexFromRpc(result))).catch(() => {})
}
const CODEX_MODELS_EVERY_MS = 6 * 60 * 60 * 1000
async function refreshCodexModels() {
  try {
    const items = await chatgpt.accounts.models()
    if (items === null) return
    const before = Object.keys(catalog.current.models)
    catalog.save(items)
    const after = Object.keys(catalog.current.models)
    const removed = before.filter(id => !after.includes(id))
    const added = after.filter(id => !before.includes(id))
    if (removed.length || added.length) line(`models: ${removed.join(', ') || '(none)'} -> ${added.join(', ') || '(none)'}`)
  } catch (error) {
    line(`WARN could not refresh model catalog: ${error.message}`)
  }
}
const hostOf = new WeakMap()
const stats = { startedAt: Date.now(), connects: 0, intercepted: 0, tunnels: 0, modelCalls: 0, failures: 0, inFlight: 0, fallbacks: 0 }
const usage = {}
// The newest ChatGPT call answered by Claude instead: { at, from, reason }, for the mod's footer.
let lastFallback = null
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// claude.ai is opened only for the Desktop picker.
const intercepted = new Set([...cfg.intercept, ...(picker ? ['claude.ai'] : [])])
const QUIET = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ECANCELED', 'ERR_STREAM_PREMATURE_CLOSE'])
const quiet = (error) => QUIET.has(error?.code)

// ---------------------------------------------------------------- CONNECT

function parseTarget(authority) {
  const match = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(authority || '')
  return { hostname: (match?.[1] || '').toLowerCase(), port: Number(match?.[2] || 443) }
}

function onConnect(req, client, head) {
  stats.connects++
  client.on('error', (error) => { if (!quiet(error)) line(`WARN client socket ${error.code || error.message}`) })
  const { hostname, port } = parseTarget(req.url)
  if (port === 443 && intercepted.has(hostname)) {
    stats.intercepted++
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head?.length) client.unshift(head)
    const secure = new tls.TLSSocket(client, { isServer: true, secureContext, ALPNProtocols: ['http/1.1'] })
    secure.on('error', (error) => { if (!quiet(error)) line(`WARN tls ${hostname}: ${error.code || error.message}`) })
    hostOf.set(secure, hostname)
    mitm.emit('connection', secure)
    return
  }
  stats.tunnels++
  const upstream = net.connect(port, hostname, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head?.length) upstream.write(head)
    upstream.pipe(client)
    client.pipe(upstream)
  })
  upstream.setNoDelay(true)
  upstream.on('error', (error) => {
    if (!quiet(error)) line(`WARN tunnel ${hostname}:${port} ${error.code || error.message}`)
    if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
  })
  client.on('close', () => upstream.destroy())
  upstream.on('close', () => client.destroy())
}

// ---------------------------------------------------------------- requests

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function systemText(body) {
  const system = body?.system
  if (typeof system === 'string') return system
  if (Array.isArray(system)) return system.filter((b) => b?.type === 'text').map((b) => b.text).join('\n')
  return ''
}

/** What a model call is, for the log. */
function describe(body, pathname, req) {
  const model = typeof body?.model === 'string' ? body.model : '-'
  const entry = {
    kind: pathname.endsWith('/count_tokens') ? 'count_tokens' : 'messages',
    source: model,
    target: model,
    provider: 'anthropic',
    stream: body?.stream === true,
  }
  const session = req.headers['x-claude-code-session-id']
  if (session) entry.session = String(session)
  const effort = body?.output_config?.effort
  if (typeof effort === 'string') entry.effort = effort
  if (!(Array.isArray(body?.tools) && body.tools.length) &&
    systemText(body).trimStart().startsWith('You are a security monitor for autonomous AI coding agents.')) {
    entry.purpose = 'auto-mode-classifier'
  }
  return entry
}

function logLine(record) {
  const u = record.usage
  line(`${record.provider.toUpperCase()} ${record.source}${record.target !== record.source ? `->${record.target}` : ''}${record.effort ? `@${record.effort}` : ''} ${record.kind} -> ${record.status} ${(record.ms / 1000).toFixed(1)}s` +
    (u ? ` in=${u.input} cached=${u.cached} write=${u.cacheWrite} out=${u.output}` : '') +
    (record.stopReason ? ` stop=${record.stopReason}` : '') + (record.account ? ` acct=${record.account}` : '') + (record.note ? ` ${record.note}` : ''))
}

function record(entry, started, result) {
  const value = { ...entry, id: randomUUID(), at: new Date(started).toISOString(), ms: Date.now() - started, ...result, ok: result.status === 200 }
  logRequest(value)
  addUsage(usage, value)
  logLine(value)
}

/** Answers locally with an Anthropic-shaped error and logs it. */
function refuse(res, status, payload, entry, started, extra) {
  const body = typeof payload === 'string' ? errorBody(payload, 'invalid_request_error') : JSON.stringify(payload)
  if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }).end(body)
  record(entry, started, { status, ...extra })
}

/**
 * A model call answered by ChatGPT instead of Anthropic. A failure that has not reached the client
 * is tried again when it looks passing (network, 5xx), then the call goes to Claude (FALLBACK).
 */
async function routed(req, res, pathname, json, decision, entry, started) {
  entry = { ...entry, provider: 'chatgpt', target: decision.model, effort: decision.effort }
  const thread = threadDecision(json)
  if (thread === 'refuse') {
    return refuse(res, 400, THREAD_UNSUPPORTED, entry, started, { note: 'thread continue refused -> CLI resends stateless', refusal: 'thread-continue' })
  }
  if (thread === 'strip') {
    delete json.thread
    delete json.diagnostics
  }
  const fb = cfg.fallback
  stats.inFlight++
  let failed = null
  try {
    for (let attempt = 0; ; attempt++) {
      const result = await chatgpt.handle(res, pathname, json, decision.model, decision.effort, { deferFailure: fb.enabled, session: entry.session })
      if (!result.deferred) {
        if (result.status !== 200) stats.failures++
        return record(entry, started, result)
      }
      stats.failures++
      record(entry, started, { ...result, note: `${result.note} (attempt ${attempt + 1})` })
      if (!transient(result.status) || attempt >= fb.retries || res.destroyed) { failed = result; break }
      await sleep(1000 * 3 ** attempt)
    }
  } catch (error) {
    stats.failures++
    line(`ERROR chatgpt ${error.stack || error.message}`)
    if (!fb.enabled || res.headersSent) {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' }).end(errorBody(`chatgpt adapter failed: ${error.message}`))
      else res.destroy()
      return record(entry, started, { status: 502, note: `adapter error ${error.message}` })
    }
    failed = { status: 502, note: `adapter error ${error.message}` }
  } finally {
    stats.inFlight--
  }
  if (res.destroyed) return
  stats.fallbacks++
  lastFallback = { at: Date.now(), from: decision.model, to: fb.model, effort: fb.effort, reason: String(failed.note ?? failed.status).slice(0, 200) }
  line(`FALLBACK ${decision.model} -> ${fb.model}@${fb.effort}: ${lastFallback.reason}`)
  const body = Buffer.from(JSON.stringify(toClaude(json, { model: fb.model, effort: fb.effort })))
  forward(req, res, 'api.anthropic.com', body, { ...entry, provider: 'anthropic', target: fb.model, effort: fb.effort, note: `fallback from ${decision.model}` }, Date.now())
}

/** Claude Code's WebSearch side request, answered by ChatGPT. False on failure: Anthropic answers instead. */
async function serveSearch(res, json, search, entry, started) {
  const { model, effort } = cfg.webSearch
  const decision = decide({ model, output_config: { effort } }, cfg)
  const settings = decision.provider === 'chatgpt' ? { ...cfg.webSearch, model: decision.model, effort: decision.effort } : cfg.webSearch
  stats.inFlight++
  try {
    const outcome = await chatgpt.searchWeb(search, settings)
    const model = typeof json.model === 'string' ? json.model : 'unknown'
    const stream = json.stream === true
    const answer = webSearchMessage(model, search, outcome)
    const payload = stream ? webSearchSse(answer) : JSON.stringify(answer)
    res.writeHead(200, stream
      ? { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }
      : { 'content-type': 'application/json' }).end(payload)
    record({ ...entry, provider: 'chatgpt', target: settings.model, effort: settings.effort, purpose: 'web-search' }, started, {
      status: 200, ...(outcome.usage ? { usage: outcome.usage } : {}), account: outcome.account, note: `web search: ${outcome.hits.length} results`,
    })
    return true
  } catch (error) {
    line(`WARN web search via chatgpt failed, Anthropic answers instead: ${error.message}`)
    return false
  } finally {
    stats.inFlight--
  }
}

function errorBody(message, type = 'api_error') {
  return JSON.stringify({ type: 'error', error: { type, message: `eddy: ${message}` } })
}

async function handle(req, res) {
  const host = hostOf.get(req.socket) || String(req.headers.host || '').split(':')[0]
  const started = Date.now()
  const pathname = req.url.split('?')[0]
  const modelCall = host === 'api.anthropic.com' && req.method === 'POST' &&
    (pathname === '/v1/messages' || pathname === '/v1/messages/count_tokens')
  if (!modelCall) {
    if (req.method === 'GET' && host === 'api.anthropic.com' && pathname.startsWith(CLI_BOOTSTRAP)) return forward(req, res, host, null, null, started, editCli)
    if (req.method === 'GET' && host === 'claude.ai' && picker && isPickerPath(pathname)) {
      // Never let the app revalidate against a copy we did not edit.
      delete req.headers['if-none-match']
      delete req.headers['if-modified-since']
      return forward(req, res, host, null, null, started, editPicker)
    }
    return forward(req, res, host, null, null, started)
  }
  let body
  try {
    body = await readBody(req)
  } catch {
    return
  }
  let json = null
  try { json = JSON.parse(body.toString('utf8')) } catch {}
  const entry = describe(json, pathname, req)
  stats.modelCalls++
  const search = json && cfg.webSearch.enabled && pathname === '/v1/messages' ? webSearchQuery(json) : null
  if (search && await serveSearch(res, json, search, entry, started)) return
  const decision = json ? decide(json, cfg) : { provider: 'anthropic' }
  if (decision.refuse) return refuse(res, 400, decision.refuse, { ...entry, provider: 'refused' }, started, { refusal: 'unroutable', note: decision.refuse })
  if (decision.provider === 'chatgpt') return routed(req, res, pathname, json, decision, entry, started)
  // A continue of a turn ChatGPT answered carries no marker; Anthropic has no such thread (404).
  // The thread refusal makes the CLI resend the whole conversation, marker included.
  if (json && continuesTranslatedTurn(json)) {
    return refuse(res, 400, THREAD_UNSUPPORTED, entry, started, { note: 'continue of a translated turn refused -> CLI resends stateless', refusal: 'thread-continue' })
  }
  const upstream = json && forAnthropic(json)
  if (upstream && upstream !== json) body = Buffer.from(JSON.stringify(upstream))
  forward(req, res, host, body, entry, started)
}

function editCli(json) {
  const models = routedModels(cfg)
  injectCli(json, models)
  return `bootstrap: +${models.length} models`
}

function editPicker(json) {
  if (!Array.isArray(json.model_selector_config)) return null
  const added = injectPicker(json, routedModels(cfg), (model) => cfg.chatgpt.models[model])
  return `picker: +${added} entries`
}

/** A bootstrap answer, read whole, decoded, edited and sent uncompressed. Unedited on any failure. */
function sendEdited(upRes, res, edit, label) {
  const chunks = []
  upRes.on('data', (chunk) => chunks.push(chunk))
  upRes.on('end', () => {
    let out = Buffer.concat(chunks)
    const headers = { ...upRes.headers }
    if (upRes.statusCode === 200) {
      try {
        const json = JSON.parse(decode(out, upRes.headers['content-encoding']).toString('utf8'))
        const note = edit(json)
        if (note) {
          out = Buffer.from(JSON.stringify(json))
          delete headers['content-encoding']
          delete headers.etag
          line(`EDIT ${label} ${note}`)
        }
      } catch (error) {
        line(`WARN ${label} not edited: ${error.message}`)
      }
    }
    delete headers['transfer-encoding']
    headers['content-length'] = String(out.length)
    res.writeHead(upRes.statusCode, headers)
    res.end(out)
  })
}

/** Sends a request to the real host and streams the answer back, tapping model calls for usage. */
function forward(req, res, host, body, entry, started, edit = null) {
  stats.inFlight++
  let settled = false
  const headers = { ...req.headers }
  delete headers['proxy-connection']
  delete headers['proxy-authorization']
  headers.host = host
  if (body) {
    headers['content-length'] = String(body.length)
    delete headers['transfer-encoding']
  }
  const finish = (status, extra = {}) => {
    if (settled) return
    settled = true
    stats.inFlight--
    if (!entry) return
    const ms = Date.now() - started
    const record = { ...entry, id: randomUUID(), at: new Date(started).toISOString(), ms, status, ok: status === 200, ...extra }
    logRequest(record)
    addUsage(usage, record)
    const u = record.usage
    line(`${record.provider.toUpperCase()} ${record.source}${record.effort ? `@${record.effort}` : ''} ${record.kind} -> ${status} ${(ms / 1000).toFixed(1)}s` +
      (u ? ` in=${u.input} cached=${u.cached} write=${u.cacheWrite} out=${u.output}` : '') +
      (record.stopReason ? ` stop=${record.stopReason}` : '') + (record.note ? ` ${record.note}` : ''))
  }

  const upstream = https.request({
    host, port: 443, servername: host, method: req.method, path: req.url, headers, agent: upstreamAgent,
  }, (upRes) => {
    if (edit) {
      upRes.on('end', () => finish(upRes.statusCode))
      upRes.on('error', (error) => { res.destroy(error); finish('aborted') })
      return sendEdited(upRes, res, edit, `${host}${req.url.split('?')[0]}`)
    }
    res.writeHead(upRes.statusCode, upRes.rawHeaders)
    if (host === 'api.anthropic.com') quotas.set('claude', claudeQuota(upRes.headers))
    const tap = entry ? new UsageTap(upRes.headers) : null
    upRes.on('data', (chunk) => {
      tap?.write(chunk)
      if (!res.write(chunk)) {
        upRes.pause()
        res.once('drain', () => upRes.resume())
      }
    })
    upRes.on('end', async () => {
      res.end()
      if (!entry) {
        if (upRes.statusCode >= 500) line(`WARN ${req.method} ${host}${req.url.split('?')[0]} -> ${upRes.statusCode}`)
        return finish(upRes.statusCode)
      }
      await tap.end()
      const extra = tap.error || tap.disabled ? {} : { usage: tap.usage }
      const requestId = upRes.headers['request-id']
      if (requestId) extra.upstreamRequestId = String(requestId)
      if (tap.stopReason) extra.stopReason = tap.stopReason
      if (upRes.statusCode !== 200 || tap.error) {
        stats.failures++
        extra.note = `upstream ${upRes.statusCode}${tap.error ? `: ${String(tap.error).slice(0, 160)}` : ''}`
      }
      finish(upRes.statusCode, extra)
    })
    upRes.on('error', (error) => {
      res.destroy(error)
      finish('aborted', { note: `upstream ${error.code || error.message}` })
    })
  })
  upstream.on('error', (error) => {
    stats.failures++
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(errorBody(`upstream ${host} unreachable (${error.code || error.message})`))
    } else res.destroy()
    if (!entry && !quiet(error)) line(`WARN ${req.method} ${host}${req.url.split('?')[0]} ${error.code || error.message}`)
    finish(502, { note: `upstream error ${error.code || error.message}` })
  })
  res.on('close', () => {
    if (!res.writableFinished) {
      upstream.destroy()
      finish('aborted', { note: 'client closed' })
    }
  })
  if (body) upstream.end(body)
  else req.pipe(upstream)
}

// ---------------------------------------------------------------- servers

const mitm = http.createServer({ requestTimeout: 0, headersTimeout: 0, keepAliveTimeout: 120000 }, (req, res) => {
  handle(req, res).catch((error) => {
    line(`ERROR handler ${error.stack || error.message}`)
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(errorBody(error.message))
    } else res.destroy()
  })
})
mitm.on('clientError', (error, socket) => { if (!quiet(error)) line(`WARN client ${error.code || error.message}`); socket.destroy() })

const proxy = http.createServer({ requestTimeout: 0 }, (req, res) => {
  res.writeHead(405, { 'content-type': 'text/plain' })
  res.end('eddy: CONNECT only\n')
})
proxy.on('connect', onConnect)
proxy.on('clientError', (error, socket) => { if (!quiet(error)) line(`WARN proxy ${error.code || error.message}`); socket.destroy() })

// Admin: status and shutdown. The custom header keeps browsers out (it forces a CORS preflight).
const admin = http.createServer((req, res) => {
  const send = (status, value) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  if (req.method === 'GET' && req.url === '/status') {
    refreshCodexQuota()
    return send(200, { name: 'eddy', version: VERSION, pid: process.pid, port: cfg.port, home: paths.home, uptimeMs: Date.now() - stats.startedAt, mode: 'normal', stats, usage, quota: quotas.view(), lastFallback, chatgpt: chatgpt.status() })
  }
  if (req.method === 'POST' && req.url === '/shutdown' && req.headers['x-eddy'] === '1') {
    send(200, { ok: true })
    return shutdown('admin request')
  }
  send(404, { error: 'not found' })
})

function shutdown(reason) {
  line(`shutdown: ${reason} (in flight ${stats.inFlight})`)
  proxy.close()
  admin.close()
  const deadline = Date.now() + 15000
  const wait = setInterval(() => {
    if (stats.inFlight <= 0 || Date.now() > deadline) {
      clearInterval(wait)
      process.exit(0)
    }
  }, 200)
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('uncaughtException', (error) => {
  line(`FATAL ${error.stack || error.message}`)
  process.exit(1)
})

let listening = 0
const ready = () => {
  if (++listening < 2) return
  line(`eddy router ${VERSION} listening on 127.0.0.1:${cfg.port} (admin ${cfg.adminPort}) intercept=${[...intercepted].join(',')} startup ${Math.round(process.uptime() * 1000)}ms pid ${process.pid}`)
  refreshCodexModels()
  setInterval(refreshCodexModels, CODEX_MODELS_EVERY_MS).unref()
}
for (const [server, port, name] of [[proxy, cfg.port, 'proxy'], [admin, cfg.adminPort, 'admin']]) {
  server.on('error', (error) => {
    line(`FATAL ${name} port ${port}: ${error.code || error.message}`)
    process.exit(1)
  })
  server.listen(port, '127.0.0.1', ready)
}
