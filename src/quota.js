// Plan limits per provider as used percent of the 5-hour and the weekly window. Claude's come from
// the rate-limit headers on answers passing through, Codex's from its answers and its app-server.
// The last values are kept on disk so a restarted router still has something to show.
import fs from 'node:fs'

const FIVE_HOURS = 300
const WEEK = 10080

function percent(value) {
  return Number.isFinite(value) && value >= 0 ? Math.min(100, Math.round(value)) : null
}

/** Anthropic's unified limits: utilization is a fraction, reset is epoch seconds. */
export function claudeQuota(headers, at = Date.now()) {
  const window = (key) => {
    const raw = headers[`anthropic-ratelimit-unified-${key}-utilization`]
    if (raw === undefined || String(raw).trim() === '') return null
    const used = percent(Number(raw) * 100)
    if (used === null) return null
    const reset = Number(headers[`anthropic-ratelimit-unified-${key}-reset`])
    return { used, resetsAt: Number.isFinite(reset) && reset > 0 ? reset * 1000 : null }
  }
  const five = window('5h')
  const week = window('7d')
  return five || week ? { at, five, week } : null
}

function byDuration(windows, at) {
  const out = { at, five: null, week: null }
  for (const [slot, w] of windows) {
    if (!w) continue
    const key = w.minutes === WEEK ? 'week' : w.minutes === FIVE_HOURS ? 'five' : slot
    out[key] = { used: w.used, resetsAt: w.resetsAt }
  }
  return out.five || out.week ? out : null
}

/** The adapter's header snapshot: `{ at, primary, secondary }` with resetsAt in ms. */
export function codexFromHeaders(snapshot) {
  if (!snapshot) return null
  const w = (x) => x && percent(x.used) !== null ? { used: percent(x.used), minutes: x.minutes, resetsAt: x.resetsAt } : null
  return byDuration([['five', w(snapshot.primary)], ['week', w(snapshot.secondary)]], snapshot.at)
}

/** Codex app-server `account/rateLimits/read`: usedPercent, windowDurationMins, resetsAt in seconds. */
export function codexFromRpc(result, at = Date.now()) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits
  if (!limits) return null
  const w = (x) => x && percent(x.usedPercent) !== null
    ? { used: percent(x.usedPercent), minutes: x.windowDurationMins ?? null, resetsAt: Number.isFinite(x.resetsAt) ? x.resetsAt * 1000 : null }
    : null
  return byDuration([['five', w(limits.primary)], ['week', w(limits.secondary)]], at)
}

export class QuotaBook {
  constructor(file) {
    this.file = file
    this.values = { claude: null, codex: null }
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      for (const key of ['claude', 'codex']) if (saved?.[key]?.at) this.values[key] = saved[key]
    } catch {}
  }

  set(provider, value) {
    if (!value) return
    const before = this.values[provider]
    this.values[provider] = value
    const same = (a, b) => a?.used === b?.used && a?.resetsAt === b?.resetsAt
    if (before && same(before.five, value.five) && same(before.week, value.week)) return
    try { fs.writeFileSync(this.file, JSON.stringify(this.values), { mode: 0o600 }) } catch {}
  }

  ageMs(provider, now = Date.now()) {
    const at = this.values[provider]?.at
    return at ? now - at : Infinity
  }

  view() {
    return this.values
  }
}
