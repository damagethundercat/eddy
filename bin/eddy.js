#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDirs, loadConfig, paths } from '../src/config.js'
import { caTrusted, connect, disconnect, where } from '../src/switch.js'
import { ChatGptAccounts, login } from '../src/providers/chatgpt/accounts.js'

// Imports load first in ESM; this stops every command before it does anything on an older Node.
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`eddy needs Node.js 24 or newer; this is ${process.version} at ${process.execPath}. Run it with a Node 24 binary (for example \`nvm use 24\`, or the full path to node 24).`)
  process.exit(1)
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const cfg = loadConfig()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function supervisorPid() {
  try {
    const pid = Number(fs.readFileSync(paths.supervisorPid, 'utf8'))
    return pid && alive(pid) ? pid : null
  } catch {
    return null
  }
}

async function status() {
  try {
    const res = await fetch(`http://127.0.0.1:${cfg.adminPort}/status`, { signal: AbortSignal.timeout(2000) })
    const value = await res.json()
    if (value.name !== 'eddy' || value.home !== paths.home) throw new Error('Admin port belongs to a different profile')
    return value
  } catch (error) {
    if (error.message === 'Admin port belongs to a different profile') throw error
    return null
  }
}

async function waitFor(check, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(200)
  }
  return null
}

const commands = {
  async start(flag) {
    if (flag === '--recover' && fs.existsSync(paths.stopFlag)) return
    ensureDirs()
    if (![paths.caCert, paths.leafCert, paths.leafKey].every(file => fs.existsSync(file))) {
      throw new Error('Run eddy setup before starting the router')
    }
    await status()
    const pid = supervisorPid()
    if (pid) return console.log(`already running (supervisor ${pid})`)
    const child = spawn(process.execPath, [path.join(root, 'src', 'supervisor.js')], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    const s = await waitFor(status, 15000)
    if (!s) process.exitCode = 1
    console.log(s ? `started: router ${s.pid} on 127.0.0.1:${s.port}` : 'supervisor started, router not answering yet (see logs)')
  },
  async stop() {
    const current = await status()
    ensureDirs()
    fs.writeFileSync(paths.stopFlag, 'eddy stop')
    const pid = supervisorPid()
    try {
      if (current) await fetch(`http://127.0.0.1:${cfg.adminPort}/shutdown`, { method: 'POST', headers: { 'x-eddy': '1' }, signal: AbortSignal.timeout(2000) })
    } catch {}
    const gone = await waitFor(async () => !pid || !alive(pid), 20000)
    if (!gone && pid) process.kill(pid)
    console.log('stopped')
  },
  async restart() {
    const before = await status()
    if (!before) return commands.start()
    fs.rmSync(paths.stopFlag, { force: true })
    await fetch(`http://127.0.0.1:${cfg.adminPort}/shutdown`, { method: 'POST', headers: { 'x-eddy': '1' } }).catch(() => {})
    const after = await waitFor(async () => {
      const s = await status()
      return s && s.pid !== before.pid ? s : null
    }, 20000)
    console.log(after ? `restarted: router ${before.pid} -> ${after.pid}` : 'restart requested; new router not answering yet (see logs)')
  },
  async status() {
    const s = await status()
    const pid = supervisorPid()
    if (!s) return console.log(`router: not answering on ${cfg.adminPort}; supervisor: ${pid ?? 'not running'}`)
    console.log(JSON.stringify({ supervisor: pid, ...s }, null, 2))
  },
  async setup() {
    ensureDirs()
    execFileSync(process.execPath, [path.join(root, 'scripts', 'gen-certs.js')], { stdio: ['ignore', 'ignore', 'inherit'] })
    await commands.doctor()
  },
  async doctor() {
    const router = await status()
    print({
      platform: process.platform,
      node: process.version,
      certificates: [paths.caCert, paths.leafCert, paths.leafKey].every(file => fs.existsSync(file)),
      desktopCaTrusted: caTrusted(),
      chatgptSignedIn: new ChatGptAccounts({ profile: cfg.chatgpt.profile }).read().length > 0,
      router: router?.mode ?? 'stopped',
      ...where(),
    })
  },
  async login() {
    await login(cfg.chatgpt.profile)
  },
  async connect(target = 'cli') {
    if (!(await status())) throw new Error('Start Eddy before connecting Claude')
    print(connect(target, cfg))
    if (target === 'desktop') await commands.restart()
  },
  async disconnect(target = 'cli') {
    print(disconnect(target))
    if (target === 'desktop' && await status()) await commands.restart()
  },
  async usage() {
    const router = await status()
    const accounts = new ChatGptAccounts({ profile: cfg.chatgpt.profile })
    const result = await accounts.rateLimits().catch(() => null)
    print({
      since: router ? new Date(Date.now() - router.uptimeMs).toISOString() : null,
      tokens: router?.usage ?? null,
      codex: result?.rateLimitsByLimitId ?? result?.rateLimits ?? null,
    })
  },
  async update() {
    const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    if (await status()) throw new Error('Stop Eddy before updating')
    if (git(['status', '--porcelain']).trim()) throw new Error('Commit or stash local edits before updating')
    console.log(git(['pull', '--ff-only']).trim())
  },
  async where() {
    console.log(JSON.stringify(where(), null, 2))
  },
  async logs(n = '30') {
    const text = fs.readFileSync(paths.routerLog, 'utf8').trimEnd().split('\n')
    console.log(text.slice(-Number(n)).join('\n'))
  },
}

const print = value => console.log(JSON.stringify(value, null, 2))

const [name = 'status', ...args] = process.argv.slice(2)
if (!Object.hasOwn(commands, name)) {
  console.log('usage: eddy setup | doctor | login | start | stop | restart | status | usage | connect [cli|desktop] | disconnect [cli|desktop] | where | update | logs [n]')
  process.exit(1)
}
try {
  await commands[name](...args)
} catch (error) {
  console.error('eddy: ' + error.message)
  process.exitCode = 1
}
