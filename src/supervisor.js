// Both a crash and a clean router exit trigger a restart unless Eddy was told to stop.
import { execFileSync, spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDirs, paths } from './config.js'
import { stamp } from './log.js'

const routerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'router.js')

function log(text) {
  try { fs.appendFileSync(paths.supervisorLog, `${stamp()} ${text}\n`) } catch {}
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

ensureDirs()
try {
  const other = Number(fs.readFileSync(paths.supervisorPid, 'utf8'))
  if (other && other !== process.pid && alive(other)) {
    console.error(`supervisor already running (pid ${other})`)
    process.exit(0)
  }
} catch {}
fs.writeFileSync(paths.supervisorPid, String(process.pid))
fs.rmSync(paths.stopFlag, { force: true })
log(`supervisor ${process.pid} started (node ${process.version})`)

let child = null
let quickFailures = 0
// Crashes (non-zero exits) of the full router in the last CRASH_WINDOW_MS. CRASH_LIMIT of them and
// the safe router (src/safe.js) takes the ports instead: Claude keeps working, ChatGPT does not.
const CRASH_LIMIT = 3
const CRASH_WINDOW_MS = 120000
// While safe, the full router is tried again this often (a passing cause, such as a busy port).
const RETRY_FULL_MS = 15 * 60000
const safePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'safe.js')
let crashes = []
let mode = 'full'
let retryTimer = null

/** The router's last FATAL line (router.log), else the last error on its stderr. */
function lastError() {
  for (const [file, pattern] of [[paths.routerLog, /FATAL/], [path.join(paths.logs, 'router.stderr.log'), /error|Error/]]) {
    try {
      const tail = fs.readFileSync(file, 'utf8').slice(-20000).trimEnd().split(/\r?\n/)
      const found = tail.reverse().find((l) => pattern.test(l))
      if (found) return found.replace(/^\S+\s+/, '').trim().slice(0, 200)
    } catch {}
  }
  return ''
}

function start(which = mode, reason = '') {
  if (fs.existsSync(paths.stopFlag)) return quit('stop flag')
  mode = which
  const startedAt = Date.now()
  const err = fs.openSync(path.join(paths.logs, 'router.stderr.log'), 'a')
  // Do not inherit the proxy from a shell that may already be running through Eddy.
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^(https?|all|no)_proxy$/i.test(key) || key === 'NODE_USE_ENV_PROXY') delete env[key]
  if (which === 'safe') env.EDDY_SAFE_REASON = reason
  child = spawn(process.execPath, [which === 'safe' ? safePath : routerPath], { stdio: ['ignore', 'ignore', err], windowsHide: true, env })
  fs.closeSync(err)
  log(`${which === 'safe' ? 'safe router' : 'router'} started pid ${child.pid}`)
  child.on('exit', (code, signal) => {
    log(`${which} router ${child.pid} exited code=${code} signal=${signal}`)
    child = null
    if (fs.existsSync(paths.stopFlag)) return quit('stop flag')
    if (which === 'safe') {
      // A clean exit is a restart request (eddy restart, or the retry below): try the full router.
      if (code === 0) {
        clearTimeout(retryTimer)
        crashes = []
        quickFailures = 0
        return start('full')
      }
      return setTimeout(() => start('safe', reason), 2000)
    }
    if (code !== 0) {
      const now = Date.now()
      crashes = [...crashes.filter((t) => now - t < CRASH_WINDOW_MS), now]
      if (crashes.length >= CRASH_LIMIT) {
        const why = `router crashed ${crashes.length}x in ${CRASH_WINDOW_MS / 60000} min: ${lastError() || `exit ${code}`}`
        log(`falling back to the safe router: ${why}`)
        crashes = []
        retryTimer = setTimeout(retryFull, RETRY_FULL_MS)
        return start('safe', why)
      }
    }
    quickFailures = Date.now() - startedAt < 10000 && code !== 0 ? quickFailures + 1 : 0
    const delay = quickFailures === 0 ? 100 : Math.min(30000, 1000 * 2 ** (quickFailures - 1))
    if (delay > 100) log(`restarting in ${delay}ms (quick failures ${quickFailures})`)
    setTimeout(() => start('full'), delay)
  })
}

/** Asks the safe router to step down; its clean exit starts the full router. */
function retryFull() {
  if (mode !== 'safe') return
  log('trying the full router again')
  let ports = { adminPort: 8891 }
  try { ports = { ...ports, ...JSON.parse(fs.readFileSync(paths.config, 'utf8')) } } catch {}
  fetch(`http://127.0.0.1:${ports.adminPort}/shutdown`, { method: 'POST', headers: { 'x-eddy': '1' } }).catch(() => child?.kill())
}

function quit(reason) {
  log(`supervisor exiting: ${reason}`)
  try {
    if (Number(fs.readFileSync(paths.supervisorPid, 'utf8')) === process.pid) fs.rmSync(paths.supervisorPid, { force: true })
  } catch {}
  process.exit(0)
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(signal, () => {
    fs.writeFileSync(paths.stopFlag, signal)
    if (child) child.kill()
    else quit(signal)
  })
}

// The server certificate lasts a year (what browsers and macOS accept); a new one is signed by the
// same CA a month before it ends, so the trust the person gave at install keeps working.
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000
const genCerts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'gen-certs.js')
function renewLeafIfDue() {
  try {
    const ends = Date.parse(new X509Certificate(fs.readFileSync(paths.leafCert)).validTo)
    if (ends - Date.now() > RENEW_BEFORE_MS) return false
    execFileSync(process.execPath, [genCerts, '--renew-leaf'], { stdio: 'ignore', windowsHide: true })
    log(`server certificate renewed (the old one ended ${new Date(ends).toISOString()})`)
    return true
  } catch (error) {
    log(`server certificate renewal failed: ${error.message}`)
    return false
  }
}
// A running router holds the old certificate: a clean shutdown makes the loop above start a new one.
setInterval(() => {
  if (!renewLeafIfDue() || mode !== 'full') return
  let ports = { adminPort: 8891 }
  try { ports = { ...ports, ...JSON.parse(fs.readFileSync(paths.config, 'utf8')) } } catch {}
  fetch(`http://127.0.0.1:${ports.adminPort}/shutdown`, { method: 'POST', headers: { 'x-eddy': '1' } }).catch(() => child?.kill())
}, 12 * 60 * 60 * 1000).unref()

renewLeafIfDue()
start('full')
