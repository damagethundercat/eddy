// Only fields owned by Eddy are restored. Other settings may be edited while connected.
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

export function readJson(file, missing) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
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
  const { appliedId } = readJson(path.join(files.library, '_meta.json'), {})
  if (typeof appliedId !== 'string' || !/^[\w-]+$/.test(appliedId)) return null
  const file = path.join(files.library, appliedId + '.json')
  return fs.existsSync(file) ? file : null
}

function profile(target) {
  if (target !== 'cli' && target !== 'desktop') throw new Error('Expected cli or desktop')
  return path.join(paths.home, 'connection-' + target + '.json')
}

export function caTrusted() {
  if (!fs.existsSync(paths.caCert)) return false
  try {
    if (process.platform === 'darwin') {
      execFileSync('/usr/bin/security', ['verify-cert', '-c', paths.caCert, '-p', 'basic'], { stdio: 'ignore' })
    } else if (process.platform === 'win32') {
      const thumb = new X509Certificate(fs.readFileSync(paths.caCert)).fingerprint.replaceAll(':', '')
      execFileSync('certutil.exe', ['-user', '-store', 'Root', thumb], { stdio: 'ignore' })
    } else return false
    return true
  } catch { return false }
}

export function connect(target, cfg = loadConfig()) {
  ensureDirs()
  if (!fs.existsSync(paths.caCert)) throw new Error('Run eddy setup to generate certificates first')
  const stateFile = profile(target)
  if (fs.existsSync(stateFile)) {
    const state = readJson(stateFile)
    const current = readJson(state.file, {})
    const values = state.nested ? current.env ?? {} : current
    if (Object.entries(state.values).every(([key, value]) => values[key] === value)) return { target, file: state.file, alreadyConnected: true }
    throw new Error('Connection settings changed. Run eddy disconnect before connecting again.')
  }
  const nested = target === 'cli'
  const file = nested ? files.settings : desktopFile()
  if (!file) throw new Error('Claude Desktop has no active third-party profile')
  if (!nested && !caTrusted()) throw new Error('Trust the Eddy CA in the current user certificate store before connecting Desktop')
  const json = readJson(file, {})
  const old = nested ? json.env ?? {} : json
  // Other plugin folders already listed stay; Eddy's mod is added to the end.
  const dirs = typeof old.CLAUDE_CODE_PLUGIN_DIRS === 'string' ? old.CLAUDE_CODE_PLUGIN_DIRS.split(path.delimiter).filter(Boolean) : []
  const pluginDirs = dirs.includes(files.mod) ? dirs : [...dirs, files.mod]
  const values = nested
    ? {
        HTTPS_PROXY: proxy(cfg), NODE_EXTRA_CA_CERTS: paths.caCert, CLAUDE_CODE_PLUGIN_DIRS: pluginDirs.join(path.delimiter), EDDY_HOME: paths.home,
        // The mod restarts Eddy with this Node: app PATHs (macOS Desktop above all) may lack it or hold an older one.
        EDDY_NODE: process.execPath,
      }
    : { egressProxyUrl: proxy(cfg) }
  const before = Object.fromEntries(Object.keys(values).filter((key) => Object.hasOwn(old, key)).map((key) => [key, old[key]]))
  const backup = path.join(paths.home, 'backup', target + '-' + randomUUID() + '.json')
  writeJson(backup, json)
  // Keep the restore record if a crash interrupts the settings write.
  writeJson(stateFile, { file, nested, values, before, hadEnv: Object.hasOwn(json, 'env'), backup })
  const updated = { ...old, ...values }
  writeJson(file, nested ? { ...json, env: updated } : updated)
  return { target, file, backup }
}

export function disconnect(target) {
  const stateFile = profile(target)
  const state = readJson(stateFile, null)
  if (!state) return { target, connected: false }
  const json = readJson(state.file, null)
  if (json) {
    const values = state.nested ? json.env ?? {} : json
    for (const [key, current] of Object.entries(state.values)) {
      if (values[key] !== current) continue
      if (Object.hasOwn(state.before, key)) values[key] = state.before[key]
      else delete values[key]
    }
    if (state.nested && !state.hadEnv && !Object.keys(values).length) delete json.env
    writeJson(state.file, json)
  }
  fs.rmSync(stateFile)
  return { target, connected: false, backup: state.backup }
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
