#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDirs, loadConfig, paths } from '../src/config.js'
import { caTrusted, connect, connected, disconnect, installAgent, removeAgent, trustCa, untrustCa, where } from '../src/switch.js'
import * as autostart from '../src/autostart.js'
import { ChatGptAccounts, login } from '../src/providers/chatgpt/accounts.js'

// Imports load first in ESM; this stops every command before it does anything on an older Node.
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`eddy needs Node.js 24 or newer; this is ${process.version} at ${process.execPath}. Run it with a Node 24 binary (for example \`nvm use 24\`, or the full path to node 24).`)
  process.exit(1)
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let cfg = loadConfig()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const certsReady = () => [paths.caCert, paths.leafCert, paths.leafKey].every(file => fs.existsSync(file))
const signedIn = () => new ChatGptAccounts({ profile: cfg.chatgpt.profile }).read().length > 0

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

/** The codex on this shell's PATH (macOS, Linux), recorded so launchd and the Claude app find it. */
function findCodex() {
  if (process.platform === 'win32') {
    try { return execFileSync('where.exe', ['codex'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0].trim() || null } catch { return null }
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const file = path.join(dir, 'codex')
    try { fs.accessSync(file, fs.constants.X_OK); return file } catch {}
  }
  return null
}

function saveConfig(change) {
  let user = {}
  try { user = JSON.parse(fs.readFileSync(paths.config, 'utf8')) } catch {}
  const next = { ...user, ...change, chatgpt: { ...(user.chatgpt ?? {}), ...(change.chatgpt ?? {}) } }
  fs.writeFileSync(paths.config, JSON.stringify(next, null, 2) + '\n')
  cfg = loadConfig()
}

/** The exact command to run install again: this Node's full path, so an older default `node` is not picked. */
const rerun = (command = 'install') => {
  const q = (s) => process.platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`
  return process.platform === 'win32' ? `cd ${q(root)}; & ${q(process.execPath)} bin/eddy.js ${command}` : `cd ${q(root)} && ${q(process.execPath)} bin/eddy.js ${command}`
}
// Messages follow the system language: Korean on a Korean locale, English otherwise.
const korean = /^ko\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale || process.env.LANG || '')
const t = (ko, en) => korean ? ko : en
const say = (text) => console.log(text)
const step = (n, text) => console.log(`\n[${n}] ${text}`)
const mac = process.platform === 'darwin'

const commands = {
  /**
   * Everything a first install needs, in order, safe to run again: what is done is skipped.
   * The person acts only in the ChatGPT browser login and the OS dialog that trusts the certificate.
   */
  async install(...flags) {
    const desktop = !flags.includes('--no-desktop')
    say(t('Eddy를 설치합니다. 이미 끝난 단계는 건너뜁니다.', 'Installing Eddy. Steps already done are skipped.'))

    step(1, t('필요한 프로그램 확인', 'Checking requirements'))
    const codex = findCodex()
    if (!codex) throw new Error(t('Codex CLI가 없습니다. `npm install -g @openai/codex`로 설치한 뒤 다시 실행하세요.', 'Codex CLI not found. Install it with `npm install -g @openai/codex`, then run this again.'))
    ensureDirs()
    if (process.platform !== 'win32') saveConfig({ chatgpt: { codex } })
    say(`  Node ${process.version}, Codex ${codex}`)

    step(2, t('로컬 인증서', 'Local certificate'))
    if (certsReady()) say(t('  이미 있습니다.', '  Already there.'))
    else {
      execFileSync(process.execPath, [path.join(root, 'scripts', 'gen-certs.js')], { stdio: ['ignore', 'ignore', 'inherit'] })
      say(t(`  만들었습니다: ${paths.certs}`, `  Created in ${paths.certs}`))
    }

    step(3, t('ChatGPT 로그인', 'ChatGPT sign-in'))
    if (signedIn()) say(t('  이미 로그인되어 있습니다.', '  Already signed in.'))
    else {
      say(t('  브라우저에 ChatGPT 로그인 창이 열립니다. 로그인을 마치면 설치가 이어집니다.', '  A ChatGPT sign-in page opens in your browser. The install continues once you have signed in.'))
      await login(cfg.chatgpt.profile)
      if (!signedIn()) throw new Error(t('ChatGPT 로그인이 끝나지 않았습니다. 로그인을 마친 뒤 아래 명령을 다시 실행하세요.', 'ChatGPT sign-in did not finish. Sign in, then run this again:') + `\n  ${rerun()}`)
      say(t('  로그인했습니다.', '  Signed in.'))
    }

    step(4, t('Eddy 시작과 자동 시작', 'Starting Eddy, and at every login'))
    await commands.start()
    if (!(await status())) throw new Error(t('Eddy가 응답하지 않습니다. `node bin/eddy.js logs 30`을 확인하세요.', 'Eddy is not answering. See `node bin/eddy.js logs 30`.'))
    autostart.enable({ codex })
    say(t('  컴퓨터에 로그인할 때 Eddy가 자동으로 켜집니다.', '  Eddy now starts when you log in to your computer.'))

    step(5, t('Claude 앱의 Eddy 메뉴 (Auto, /eddy, 한도 표시)', 'Eddy menu in the Claude app (Auto, /eddy, usage)'))
    const mod = connect('mod', cfg)
    say(mod.alreadyConnected ? t('  이미 등록되어 있습니다.', '  Already registered.') : t(`  등록했습니다 (이전 설정 백업: ${mod.backup}).`, `  Registered (previous settings backed up to ${mod.backup}).`))

    if (desktop) {
      step(6, t('Claude Desktop 연결', 'Connecting Claude Desktop'))
      if (!caTrusted()) {
        say(t(`  Eddy 인증서를 신뢰 목록에 추가합니다. 시스템 확인 창이 뜨면 허용해 주세요${mac ? ' (Mac 암호를 물을 수 있습니다)' : ''}.`,
          `  Adding the Eddy certificate to your trusted certificates. Allow it when the system asks${mac ? ' (macOS may ask for your password)' : ''}.`))
        const trust = trustCa()
        if (!trust.trusted) {
          const where = mac ? t('Mac의 터미널 앱', 'Terminal on your Mac') : t('PowerShell 창', 'a PowerShell window')
          const reason = trust.detail ? `: ${trust.detail.split('\n')[0]}` : ''
          throw new Error((trust.noDialog
            ? t(`여기서는 시스템 확인 창을 띄울 수 없습니다(에이전트나 원격 셸). ${where}에서 아래 명령을 직접 실행하고, 확인 창이 뜨면 허용하세요.`,
              `The system dialog cannot appear here (an agent or remote shell). Run this yourself in ${where} and allow the dialog:`)
            : t(`인증서가 신뢰 목록에 추가되지 않았습니다(확인 창에서 거절했거나 실패${reason}). 아래 명령을 다시 실행하고 확인 창에서 허용하세요.`,
              `The certificate was not trusted (declined or failed${reason}). Run this again and allow the dialog:`)) + `\n  ${rerun()}`)
        }
      }
      const result = connect('desktop', cfg)
      if (result.alreadyConnected) say(t('  이미 연결되어 있습니다.', '  Already connected.'))
      else {
        say(result.createdDesktopProfile
          ? t('  Claude Desktop용 연결 설정을 새로 만들어 연결했습니다.', '  Created a connection profile for Claude Desktop and connected it.')
          : t('  Claude Desktop에 연결했습니다.', '  Connected Claude Desktop.'))
        await commands.restart()
      }
    }

    step(desktop ? 7 : 6, t('Sol 하위 에이전트', 'Sol sub-agent'))
    const agent = installAgent()
    say(agent.installed ? t(`  추가했습니다: ${agent.agent}`, `  Added ${agent.agent}`) : t(`  같은 이름의 파일이 있어 그대로 둡니다: ${agent.agent}`, `  Kept your existing ${agent.agent}`))

    say(t('\n설치가 끝났습니다.', '\nDone.'))
    if (desktop) {
      say(t(`- Claude 앱을 완전히 종료한 뒤 다시 여세요 (${mac ? '메뉴 막대에서 Claude → Quit Claude' : '작업 표시줄 트레이의 Claude 아이콘 → 종료'}).`,
        `- Quit the Claude app completely and open it again (${mac ? 'menu bar: Claude → Quit Claude' : 'system tray: Claude icon → Quit'}).`))
      say(t('- Code 탭에서 새 세션을 열고 모델 선택기에서 GPT-6.2 Sol 등을 고르면 됩니다. 입력창 아래 ⚙ 또는 /eddy로 설정과 한도를 볼 수 있습니다.',
        '- Start a new session in the Code tab and pick GPT-6.2 Sol (or another GPT model) in the model picker. ⚙ under the prompt or /eddy shows settings and usage.'))
    }
    // The full Node path: the shell's default `node` may be older than 24 (it was on a test Mac).
    say(`- ${t('상태 확인', 'Status')}: ${rerun('status')}`)
    say(`- ${t('제거', 'Uninstall')}: ${rerun('uninstall')}`)
  },

  /** Undoes install: connections, autostart, the trusted CA, the unedited Sol agent. Keeps ~/.eddy. */
  async uninstall() {
    say(t('Eddy 연결을 해제합니다.', 'Removing Eddy.'))
    for (const target of ['desktop', 'mod', 'cli']) {
      if (connected(target)) { disconnect(target); say(t(`  ${target} 연결 해제`, `  Disconnected ${target}`)) }
    }
    if (autostart.disable()) say(t('  자동 시작 해제', '  Removed the login autostart'))
    await commands.stop()
    if (untrustCa()) say(t('  Eddy 인증서를 신뢰 목록에서 제거', '  Removed the Eddy certificate from your trusted certificates'))
    if (removeAgent()) say(t('  Sol 하위 에이전트 제거', '  Removed the Sol sub-agent'))
    say(t(`\n끝났습니다. Claude 앱을 완전히 종료한 뒤 다시 여세요.\n로그인 정보와 인증서는 ${paths.home}에 남아 있습니다. 완전히 지우려면 이 폴더와 Eddy 폴더를 삭제하세요.`,
      `\nDone. Quit the Claude app completely and open it again.\nYour sign-in and certificates remain in ${paths.home}. Delete that folder and the Eddy folder to remove everything.`))
  },

  async autostart(value = 'on') {
    if (value === 'off') return print({ autostart: autostart.disable() ? 'removed' : 'not set' })
    print(autostart.enable({ codex: cfg.chatgpt.codex ?? null }))
  },

  async start(flag) {
    if (flag === '--recover' && fs.existsSync(paths.stopFlag)) return
    ensureDirs()
    if (!certsReady()) throw new Error('Run eddy install (or eddy setup) before starting the router')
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
    if (connected('desktop')) console.log('note: Claude Desktop is connected and cannot reach Claude until Eddy runs again (eddy start).')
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
      codex: cfg.chatgpt.codex ?? findCodex(),
      certificates: certsReady(),
      desktopCaTrusted: caTrusted(),
      chatgptSignedIn: signedIn(),
      router: router?.mode ?? 'stopped',
      autostart: autostart.enabled(),
      connected: { desktop: connected('desktop'), mod: connected('mod'), cli: connected('cli') },
      ...where(),
    })
  },
  async login() {
    await login(cfg.chatgpt.profile)
  },
  async connect(target = 'desktop') {
    if (target !== 'mod' && !(await status())) throw new Error('Start Eddy before connecting Claude')
    print(connect(target, cfg))
    if (target === 'desktop') await commands.restart()
  },
  async disconnect(target = 'desktop') {
    print(disconnect(target))
    if (target === 'desktop' && await status()) await commands.restart()
  },
  async usage() {
    const router = await status()
    print({ quota: router?.quota ?? null, tokens: router?.usage ?? null })
  },
  /** Pulls the newest code (fast-forward only) and restarts a running Eddy on it. */
  async update() {
    const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    if (git(['status', '--porcelain', '--untracked-files=no']).trim()) throw new Error('Commit or stash local edits before updating')
    console.log(git(['pull', '--ff-only']).trim())
    if (await status()) await commands.restart()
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
  console.log('usage: eddy install [--no-desktop] | uninstall | status | doctor | start | stop | restart | update | usage | logs [n] | login | autostart [on|off] | connect [desktop|mod|cli] | disconnect [desktop|mod|cli] | where | setup')
  process.exit(1)
}
try {
  await commands[name](...args)
} catch (error) {
  console.error('eddy: ' + error.message)
  process.exitCode = 1
}
