import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { QuotaBook, claudeQuota, codexFromHeaders, codexFromRpc } from '../src/quota.js'

test('Claude unified limit headers become 5h and weekly percents', () => {
  const q = claudeQuota({
    'anthropic-ratelimit-unified-5h-utilization': '0.06',
    'anthropic-ratelimit-unified-5h-reset': '1797000000',
    'anthropic-ratelimit-unified-7d-utilization': '0.342',
  }, 5)
  assert.deepEqual(q, { at: 5, five: { used: 6, resetsAt: 1797000000000 }, week: { used: 34, resetsAt: null } })
  assert.equal(claudeQuota({ 'content-type': 'application/json' }), null)
  assert.equal(claudeQuota({ 'anthropic-ratelimit-unified-5h-utilization': '' }), null)
})

test('Codex header snapshots and app-server limits share one shape', () => {
  const fromHeaders = codexFromHeaders({ at: 1, primary: { used: 62, minutes: 300, resetsAt: 10 }, secondary: { used: 14, minutes: 10080, resetsAt: 20 } })
  assert.deepEqual(fromHeaders, { at: 1, five: { used: 62, resetsAt: 10 }, week: { used: 14, resetsAt: 20 } })
  const fromRpc = codexFromRpc({ rateLimitsByLimitId: { codex: {
    primary: { usedPercent: 64, windowDurationMins: 300, resetsAt: 1796988053 },
    secondary: { usedPercent: 15, windowDurationMins: 10080, resetsAt: 1797515047 },
  } } }, 2)
  assert.deepEqual(fromRpc, { at: 2, five: { used: 64, resetsAt: 1796988053000 }, week: { used: 15, resetsAt: 1797515047000 } })
  assert.equal(codexFromRpc({ rateLimits: null }), null)
})

test('the last limits survive a router restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-quota-'))
  try {
    const file = path.join(dir, 'quota.json')
    new QuotaBook(file).set('claude', { at: 1, five: { used: 6, resetsAt: null }, week: null })
    assert.equal(new QuotaBook(file).view().claude.five.used, 6)
    assert.equal(new QuotaBook(file).view().codex, null)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
