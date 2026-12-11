// The safe router: what the supervisor runs when the full router keeps dying. It keeps Claude
// working without ChatGPT, the picker or any config beyond the ports: api.anthropic.com is opened
// so a call for a non-Claude model goes to Claude (FALLBACK) instead of failing; everything else,
// and api.anthropic.com too when the certificates cannot be read, is a blind tunnel.
// Its /status says `mode: "safe"` with the reason, which the mod shows as "direct" in the footer.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { paths } from './config.js'
import { FALLBACK, forAnthropic, isClaude, toClaude } from './fallback.js'

const reason = process.env.EDDY_SAFE_REASON || 'router kept failing'
const startedAt = Date.now()
let ports = { port: 8890, adminPort: 8891 }
try { ports = { ...ports, ...JSON.parse(fs.readFileSync(paths.config, 'utf8')) } } catch {}
const stats = { connects: 0, rewritten: 0, inFlight: 0 }

const log = (text) => { try { fs.appendFileSync(paths.routerLog, `${new Date().toISOString()} SAFE ${text}\n`) } catch {} }

let secureContext = null
try {
  secureContext = tls.createSecureContext({
    key: fs.readFileSync(paths.leafKey),
    cert: fs.readFileSync(paths.leafCert, 'utf8') + fs.readFileSync(paths.caCert, 'utf8'),
  })
} catch (error) {
  log(`certificates unreadable, tunnelling everything: ${error.message}`)
}

function tunnel(client, head, host, port) {
  const upstream = net.connect(port, host, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head?.length) upstream.write(head)
    upstream.pipe(client)
    client.pipe(upstream)
  })
  upstream.on('error', () => { if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n') })
  client.on('error', () => upstream.destroy())
  client.on('close', () => upstream.destroy())
  upstream.on('close', () => client.destroy())
}

const mitm = http.createServer({ requestTimeout: 0, headersTimeout: 0 }, (req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    let body = Buffer.concat(chunks)
    const path = req.url.split('?')[0]
    if (req.method === 'POST' && (path === '/v1/messages' || path === '/v1/messages/count_tokens')) {
      try {
        const json = JSON.parse(body.toString('utf8'))
        if (!isClaude(json.model)) {
          log(`${json.model} -> ${FALLBACK.model}@${FALLBACK.effort}`)
          body = Buffer.from(JSON.stringify(toClaude(json)))
          stats.rewritten++
        } else {
          const sanitized = forAnthropic(json)
          if (sanitized !== json) body = Buffer.from(JSON.stringify(sanitized))
        }
      } catch {}
    }
    const headers = { ...req.headers, host: 'api.anthropic.com', 'content-length': String(body.length) }
    delete headers['transfer-encoding']
    delete headers['proxy-connection']
    stats.inFlight++
    const up = https.request({ host: 'api.anthropic.com', port: 443, method: req.method, path: req.url, headers }, (upRes) => {
      res.writeHead(upRes.statusCode, upRes.rawHeaders)
      upRes.pipe(res)
      upRes.on('end', () => stats.inFlight--)
    })
    up.on('error', (error) => {
      stats.inFlight--
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: `eddy safe: ${error.message}` } }))
      else res.destroy()
    })
    res.on('close', () => up.destroy())
    up.end(body)
  })
})
mitm.on('clientError', (_, socket) => socket.destroy())

const proxy = http.createServer((req, res) => res.writeHead(405).end('eddy: CONNECT only\n'))
proxy.on('connect', (req, client, head) => {
  stats.connects++
  client.on('error', () => {})
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(req.url || '')
  const host = (m?.[1] || '').toLowerCase()
  const port = Number(m?.[2] || 443)
  if (secureContext && host === 'api.anthropic.com' && port === 443) {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head?.length) client.unshift(head)
    const secure = new tls.TLSSocket(client, { isServer: true, secureContext, ALPNProtocols: ['http/1.1'] })
    secure.on('error', () => {})
    return mitm.emit('connection', secure)
  }
  tunnel(client, head, host, port)
})

const admin = http.createServer((req, res) => {
  const send = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
  if (req.method === 'GET' && req.url === '/status') {
    return send(200, { name: 'eddy', mode: 'safe', home: paths.home, reason, pid: process.pid, port: ports.port, uptimeMs: Date.now() - startedAt, fallback: FALLBACK, intercepting: !!secureContext, stats })
  }
  if (req.method === 'POST' && req.url === '/shutdown' && req.headers['x-eddy'] === '1') {
    send(200, { ok: true })
    log('shutdown: admin request')
    proxy.close()
    admin.close()
    const deadline = Date.now() + 10000
    const wait = setInterval(() => { if (stats.inFlight <= 0 || Date.now() > deadline) process.exit(0) }, 200)
    return wait
  }
  send(404, { error: 'not found' })
})

process.on('uncaughtException', (error) => { log(`FATAL ${error.stack || error.message}`); process.exit(1) })
for (const [server, port] of [[proxy, ports.port], [admin, ports.adminPort]]) {
  server.on('error', (error) => { log(`FATAL port ${port}: ${error.code || error.message}`); process.exit(1) })
  server.listen(port, '127.0.0.1')
}
log(`listening on 127.0.0.1:${ports.port} (admin ${ports.adminPort}) because: ${reason}`)
