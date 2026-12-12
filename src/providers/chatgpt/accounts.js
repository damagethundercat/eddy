// Codex manages login and refresh in a profile dedicated to Eddy.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { loadConfig } from '../../config.js'

export function codexProcess(profile, operation, stdio) {
  const env = { ...process.env, CODEX_HOME: profile }
  for (const name of ['CODEX_API_KEY', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN']) delete env[name]
  const args = operation === 'login' ? ['login'] : ['app-server']
  if (process.platform === 'win32') {
    // The npm distribution on Windows installs a cmd shim.
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'codex', ...args], { env, stdio, windowsHide: operation !== 'login' })
  }
  // `eddy install` records where codex is: a router started by launchd or by the Claude app has a
  // bare PATH. The npm codex is a Node script, so this Node's folder goes on PATH as well.
  const codex = loadConfig().chatgpt.codex || 'codex'
  env.PATH = [path.dirname(process.execPath), ...(codex.includes('/') ? [path.dirname(codex)] : []), env.PATH].filter(Boolean).join(path.delimiter)
  return spawn(codex, args, { env, stdio })
}

export async function login(profile) {
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
  const config = path.join(profile, 'config.toml')
  if (!fs.existsSync(config)) {
    fs.writeFileSync(config, 'cli_auth_credentials_store = "file"\n', { mode: 0o600, flag: 'wx' })
  }
  const child = codexProcess(profile, 'login', 'inherit')
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('Codex login failed')))
  })
}

function rpc(profile, method, params) {
  const child = codexProcess(profile, 'server', ['pipe', 'pipe', 'ignore'])
  const output = createInterface({ input: child.stdout })
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Codex app-server timed out')), 10000)
    let finished = false
    function finish(error, result) {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      output.close()
      child.stdin.destroy()
      child.kill()
      if (error) reject(error)
      else resolve(result)
    }
    const send = (request) => child.stdin.write(JSON.stringify(request) + '\n')
    child.once('error', finish)
    child.once('exit', () => finish(new Error('Codex app-server exited')))
    child.stdin.on('error', finish)
    output.on('line', (line) => {
      let reply
      try { reply = JSON.parse(line) } catch { return }
      if (reply.id !== 1 && reply.id !== 2) return
      if (reply.error) return finish(new Error('Codex app-server rejected ' + method))
      if (reply.id === 2) return finish(null, reply.result)
      send({ method: 'initialized' })
      send({ id: 2, method, ...(params ? { params } : {}) })
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'eddy', title: 'Eddy', version: '0.3.0' } } })
  })
}

function expiration(token) {
  try {
    const jwt = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    return Number.isFinite(jwt.exp) ? jwt.exp * 1000 : null
  } catch { return null }
}

export class ChatGptAccounts {
  constructor({ profile, log = () => {} }) {
    this.profile = profile
    this.log = log
    this.refreshing = null
    this.retryAt = 0
  }

  read() {
    try {
      const { tokens } = JSON.parse(fs.readFileSync(path.join(this.profile, 'auth.json'), 'utf8'))
      if (!tokens?.access_token || !tokens.account_id) return []
      const id = createHash('sha256').update(tokens.account_id).digest('hex').slice(0, 12)
      return [{ id, accountId: tokens.account_id, accessToken: tokens.access_token, expiresAt: expiration(tokens.access_token) }]
    } catch { return [] }
  }

  async list() {
    const [account] = this.read()
    if (!account) return []
    if (account.expiresAt === null || account.expiresAt > Date.now() + 60000) return [account]
    if (await this.refreshAccount(account.id)) return this.read()
    return account.expiresAt > Date.now() ? [account] : []
  }

  async refreshAccount(id) {
    if (this.refreshing) return this.refreshing
    const [before] = this.read()
    if (before?.id !== id || Date.now() < this.retryAt) return false
    this.retryAt = Date.now() + 30000
    this.refreshing = rpc(this.profile, 'account/read', { refreshToken: true })
      .then(() => {
        const [after] = this.read()
        return after?.id === id && after.accessToken !== before.accessToken
      })
      .catch(() => { this.log('WARN Codex could not refresh the Eddy login'); return false })
      .finally(() => { this.refreshing = null })
    return this.refreshing
  }

  async rateLimits() {
    if (!this.read().length) return null
    return rpc(this.profile, 'account/rateLimits/read')
  }

  async models() {
    if (!this.read().length) return null
    const models = []
    const seen = new Set()
    let cursor
    do {
      const page = await rpc(this.profile, 'model/list', cursor ? { cursor } : {})
      if (!Array.isArray(page?.data)) throw new Error('invalid Codex model list')
      for (const model of page.data) models.push(model)
      cursor = page.nextCursor
      if (cursor && (typeof cursor !== 'string' || seen.has(cursor))) throw new Error('invalid Codex model cursor')
      seen.add(cursor)
    } while (cursor)
    return models
  }

  static headers(account) {
    return { authorization: 'Bearer ' + account.accessToken, 'chatgpt-account-id': account.accountId }
  }
}
