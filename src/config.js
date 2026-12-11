// Paths and configuration. State (certs, logs, config, tokens) lives outside the repo in ~/.eddy
// so the code can be versioned and replaced without touching secrets.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const home = path.resolve(process.env.EDDY_HOME || path.join(os.homedir(), '.eddy'))

export const paths = {
  home,
  config: path.join(home, 'config.json'),
  certs: path.join(home, 'certs'),
  caCert: path.join(home, 'certs', 'ca.pem'),
  caKey: path.join(home, 'certs', 'ca.key'),
  leafCert: path.join(home, 'certs', 'leaf.pem'),
  leafKey: path.join(home, 'certs', 'leaf.key'),
  logs: path.join(home, 'logs'),
  requestLog: path.join(home, 'logs', 'requests.jsonl'),
  routerLog: path.join(home, 'logs', 'router.log'),
  supervisorLog: path.join(home, 'logs', 'supervisor.log'),
  stopFlag: path.join(home, 'stop'),
  supervisorPid: path.join(home, 'supervisor.pid'),
}

export const defaults = {
  port: 8890,
  adminPort: 8891,
  // Hosts whose TLS is terminated here. Everything else is a blind tunnel.
  intercept: ['api.anthropic.com'],
  // Claude Desktop model picker: claude.ai is intercepted and its bootstrap gets the routed models.
  // Desktop connections enable the picker after the user trusts the Eddy CA.
  picker: false,
  effortClamp: { ultra: 'max' },
  // A ChatGPT call that fails before anything reached the client is tried `retries` more times when
  // the failure looks passing (network, 5xx), then sent to Anthropic on this Claude model.
  fallback: { enabled: true, model: 'claude-opus-5-5', effort: 'medium', retries: 2 },
  // Claude Code's WebSearch side request, answered by ChatGPT's hosted search. On failure the
  // request goes to Anthropic as before. `enabled: false` leaves every search with Anthropic.
  webSearch: { enabled: true, model: 'gpt-6-luna', effort: 'max', contextSize: 'low', maxResults: 10 },
  chatgpt: {
    profile: path.join(home, 'codex'),
    defaultEffort: 'high',
    // Model id -> effort levels it takes (astra capped at high by the user's choice).
    models: {
      'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-6.2-astra': ['low', 'medium', 'high'],
      'gpt-6.1-terra': ['low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
    },
    // Shown in the CLI's /model list and the Desktop picker; windows are the compaction points.
    names: { 'gpt-6.2-sol': 'GPT-6.2 Sol', 'gpt-6.2-astra': 'GPT-6.2 Astra', 'gpt-6.1-terra': 'GPT-6.1 Terra', 'gpt-6-luna': 'GPT-6 Luna' },
    windows: { 'gpt-6.2-astra': 272000, 'gpt-6.1-terra': 475000, 'gpt-6-luna': 272000 },
  },
}

export function loadConfig() {
  let user = {}
  try {
    user = JSON.parse(fs.readFileSync(paths.config, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`config.json unreadable: ${error.message}`)
  }
  return {
    ...defaults,
    ...user,
    chatgpt: { ...defaults.chatgpt, ...(user.chatgpt ?? {}) },
    webSearch: { ...defaults.webSearch, ...(user.webSearch ?? {}) },
    fallback: { ...defaults.fallback, ...(user.fallback ?? {}) },
  }
}

export function ensureDirs() {
  for (const dir of [paths.home, paths.certs, paths.logs]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
}
