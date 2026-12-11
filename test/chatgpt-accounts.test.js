import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ChatGptAccounts } from '../src/providers/chatgpt/accounts.js'

test('reads a dedicated Codex profile and observes login removal and rotation', async (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-auth-'))
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }))
  const auth = path.join(profile, 'auth.json')
  const accounts = new ChatGptAccounts({ profile })
  const token = (extra) => 'x.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, extra })).toString('base64url') + '.x'
  assert.deepEqual(await accounts.list(), [])
  fs.writeFileSync(auth, JSON.stringify({ tokens: { account_id: 'fixture-tenant', access_token: token(1) } }))
  const [first] = await accounts.list()
  assert.notEqual(first.id, first.accountId)
  assert.equal(ChatGptAccounts.headers(first).authorization, 'Bearer ' + first.accessToken)
  fs.writeFileSync(auth, JSON.stringify({ tokens: { account_id: 'fixture-tenant', access_token: token(2) } }))
  const [second] = await accounts.list()
  assert.equal(second.id, first.id)
  assert.notEqual(second.accessToken, first.accessToken)
  fs.unlinkSync(auth)
  assert.deepEqual(await accounts.list(), [])
})
