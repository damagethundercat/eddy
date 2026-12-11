// Connections to Claude. Only fields owned by Eddy are restored; other settings may be edited while
// connected.
//   desktop  Claude Desktop's egress proxy (its active configLibrary profile; one is created if none).
//   mod      Eddy's mod in Claude Code's settings: Auto and /eddy in the app's Code tab and the terminal.
//   cli      The terminal's Claude Code through Eddy (proxy and CA in Claude Code's settings). Optional.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID, X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensureDirs, loadConfig, paths } from './config.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const userHome = os.homedir()
const claude = process.env.CLAUDE_CONFIG_DIR || path.join(userHome, '.claude')
const desktopHome = process.platform === 'darwin'
  ? path.join(userHome, 'Library', 'Application Support')
  : process.env.LOCALAPPDATA || path.join(userHome, 'AppData', 'Local')
export const files = {
  settings: path.join(claude, 'settings.json'),
  agents: path.join(claude, 'agents'),
  library: path.join(desktopHome, 'Claude-3p', 'configLibrary'),
  mod: path.join(root, 'mod'),
}
const metaFile = () => path.join(files.library, '_meta.json')
const CA_NAME = 'Eddy local CA'
const keychain = () => path.join(userHome, 'Library', 'Keychains', 'login.keychain-db')

export function readJson(file, missing) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) }
  catch (error) { if (error.code === 'ENOENT' && missing !== undefined) return missing; throw error }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally { fs.rmSync(temp, { force: true }) }
}

const proxy = (cfg) => 'http://127.0.0.1:' + cfg.port
function desktopFile() {
  const { appliedId } = readJson(metaFile(), {})
  if (typeof appliedId !== 'string' || !/^[\w-]+$/.test(appliedId)) return null
  const file = path.join(files.library, appliedId + '.json')
  return fs.existsSync(file) ? file : null
}

const TARGETS = ['cli', 'mod', 'desktop']
function profile(target) {
  if (!TARGETS.includes(target)) throw new Error('Expected cli, mod or desktop')
  return path.join(paths.home, 'connection-' + target + '.json')
}
export const connected = (target) => fs.existsSync(profile(target))

export function caTrusted() {
  if (!fs.existsSync(paths.caCert)) return false
  try {
    if (process.platform === 'darwin') {
      // What Desktop does: the server certificate for api.anthropic.com, checked under the SSL policy
      // (the CA is trusted for SSL only, so the basic policy fails even when it is trusted).
      execFileSync('/usr/bin/security', ['verify-cert', '-c', paths.leafCert, '-p', 'ssl', '-s', 'api.anthropic.com'], { stdio: 'ignore' })
    } else if (process.platform === 'win32') {
      execFileSync('certutil.exe', ['-user', '-store', 'Root', thumbprint()], { stdio: 'ignore' })
    } else return false
    return true
  } catch { return false }
}
const thumbprint = () => new X509Certificate(fs.readFileSync(paths.caCert)).fingerprint.replaceAll(':', '')

/**
 * Adds the Eddy CA to the user's trust store; the OS asks the person to confirm (a dialog).
 * `{ trusted, noDialog, detail }`: noDialog when this session cannot show the dialog at all
 * (macOS over SSH or from a background agent), as opposed to the person declining.
 */
export function trustCa() {
  let detail = ''
  try {
    if (process.platform === 'darwin') {
      execFileSync('/usr/bin/security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', keychain(), paths.caCert], { stdio: ['inherit', 'ignore', 'pipe'], encoding: 'utf8' })
    } else if (process.platform === 'win32') {
      execFileSync('certutil.exe', ['-user', '-addstore', 'Root', paths.caCert], { stdio: 'ignore' })
    } else throw new Error('Trusting the CA is supported on Windows and macOS only')
  } catch (error) { detail = String(error.stderr || error.message || '').trim() }
  return { trusted: caTrusted(), noDialog: /no user interaction|interaction is not allowed/i.test(detail), detail }
}

/** Removes the Eddy CA from the user's trust store; quiet when it is not there. */
export function untrustCa() {
  if (!fs.existsSync(paths.caCert)) return false
  const quiet = (file, args) => { try { execFileSync(file, args, { stdio: 'ignore' }); return true } catch { return false } }
  if (process.platform === 'darwin') {
    quiet('/usr/bin/security', ['remove-trusted-cert', paths.caCert])
    return quiet('/usr/bin/security', ['delete-certificate', '-c', CA_NAME, keychain()])
  }
  if (process.platform === 'win32') return quiet('certutil.exe', ['-user', '-delstore', 'Root', thumbprint()])
  return false
}

function pluginDirs(value) {
  return typeof value === 'string' ? value.split(path.delimiter).filter(Boolean) : []
}

function valuesFor(target, cfg, old) {
  if (target === 'desktop') return { egressProxyUrl: proxy(cfg) }
  if (target === 'cli') return { HTTPS_PROXY: proxy(cfg), NODE_EXTRA_CA_CERTS: paths.caCert }
  // Other plugin folders already listed stay; Eddy's mod is added to the end.
  const dirs = pluginDirs(old.CLAUDE_CODE_PLUGIN_DIRS)
  return {
    CLAUDE_CODE_PLUGIN_DIRS: (dirs.includes(files.mod) ? dirs : [...dirs, files.mod]).join(path.delimiter),
    EDDY_HOME: paths.home,
    // The mod restarts Eddy with this Node: app PATHs (macOS above all) may lack it or hold an older one.
    EDDY_NODE: process.execPath,
  }
}

/**
 * `requireTrust: false` is for tests: Desktop refuses a proxy whose certificate it cannot verify,
 * so a real Desktop connection needs the CA trusted first.
 */
export function connect(target, cfg = loadConfig(), { requireTrust = true } = {}) {
  ensureDirs()
  const stateFile = profile(target)
  if (fs.existsSync(stateFile)) {
    const state = readJson(stateFile)
    const current = readJson(state.file, {})
    const values = state.nested ? current.env ?? {} : current
    if (Object.entries(state.values).every(([key, value]) => values[key] === value)) return { target, file: state.file, alreadyConnected: true }
    throw new Error(`The ${target} connection settings were changed outside Eddy. Run eddy disconnect ${target}, then connect again.`)
  }
  if (target !== 'mod' && !fs.existsSync(paths.caCert)) throw new Error('Run eddy setup to generate certificates first')
  if (target === 'desktop' && requireTrust && !caTrusted()) throw new Error('Trust the Eddy CA before connecting Desktop (eddy install does this)')
  const nested = target !== 'desktop'
  let file = nested ? files.settings : desktopFile()
  // No active Desktop profile: one is made for Eddy and applied, and removed again on disconnect.
  let created = null
  if (!file) {
    const id = randomUUID()
    created = { id, metaBefore: readJson(metaFile(), null) }
    file = path.join(files.library, id + '.json')
  }
  const json = readJson(file, {})
  const old = nested ? json.env ?? {} : json
  const values = valuesFor(target, cfg, old)
  const before = Object.fromEntries(Object.keys(values).filter((key) => Object.hasOwn(old, key)).map((key) => [key, old[key]]))
  const backup = path.join(paths.home, 'backup', target + '-' + randomUUID() + '.json')
  writeJson(backup, json)
  // Keep the restore record if a crash interrupts the settings write.
  writeJson(stateFile, { file, nested, values, before, hadEnv: Object.hasOwn(json, 'env'), backup, created })
  const updated = { ...old, ...values }
  writeJson(file, nested ? { ...json, env: updated } : updated)
  if (created) writeJson(metaFile(), { ...(created.metaBefore ?? {}), appliedId: created.id })
  return { target, file, backup, ...(created ? { createdDesktopProfile: true } : {}) }
}

export function disconnect(target) {
  const stateFile = profile(target)
  const state = readJson(stateFile, null)
  if (!state) return { target, connected: false }
  const json = readJson(state.file, null)
  if (json) {
    const values = state.nested ? json.env ?? {} : json
    for (const [key, current] of Object.entries(state.values)) {
      if (values[key] !== current) {
        // Plugin folders added since: only Eddy's own entry goes.
        if (key === 'CLAUDE_CODE_PLUGIN_DIRS' && typeof values[key] === 'string') {
          const rest = pluginDirs(values[key]).filter((dir) => dir !== files.mod)
          if (rest.length) values[key] = rest.join(path.delimiter)
          else delete values[key]
        }
        continue
      }
      if (Object.hasOwn(state.before, key)) values[key] = state.before[key]
      else delete values[key]
    }
    if (state.nested && !state.hadEnv && !Object.keys(values).length) delete json.env
    if (state.created && !Object.keys(json).length) fs.rmSync(state.file, { force: true })
    else writeJson(state.file, json)
  }
  if (state.created) {
    const meta = readJson(metaFile(), null)
    if (meta?.appliedId === state.created.id) {
      if (state.created.metaBefore) writeJson(metaFile(), state.created.metaBefore)
      else fs.rmSync(metaFile(), { force: true })
    }
  }
  fs.rmSync(stateFile)
  return { target, connected: false, backup: state.backup }
}

/** Installs the Sol sub-agent example unless a file of that name is there. */
export function installAgent() {
  const source = path.join(root, 'examples', 'eddy-sol.md')
  const target = path.join(files.agents, 'eddy-sol.md')
  if (fs.existsSync(target)) return { agent: target, installed: false }
  fs.mkdirSync(files.agents, { recursive: true })
  fs.copyFileSync(source, target)
  return { agent: target, installed: true }
}

/** Removes the Sol sub-agent only if it is still the unedited example. */
export function removeAgent() {
  const target = path.join(files.agents, 'eddy-sol.md')
  try {
    if (fs.readFileSync(target, 'utf8') !== fs.readFileSync(path.join(root, 'examples', 'eddy-sol.md'), 'utf8')) return false
    fs.rmSync(target)
    return true
  } catch { return false }
}

export function where() {
  const desktop = desktopFile()
  const cli = readJson(files.settings, {}).env ?? {}
  return {
    cliProxy: cli.HTTPS_PROXY ?? null,
    cliMod: cli.CLAUDE_CODE_PLUGIN_DIRS ?? null,
    desktopProxy: desktop ? readJson(desktop).egressProxyUrl ?? null : null,
    desktopProfile: Boolean(desktop),
  }
}
