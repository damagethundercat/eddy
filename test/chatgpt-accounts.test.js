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
  assert.equal(await accounts.models(), null)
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

test('reads all Codex model pages through the Eddy profile', async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-model-rpc-'))
  const previousPath = process.env.PATH
  t.after(() => {
    process.env.PATH = previousPath
    fs.rmSync(profile, { recursive: true, force: true })
  })
  fs.writeFileSync(path.join(profile, 'auth.json'), JSON.stringify({ tokens: { account_id: 'fixture', access_token: 'fixture' } }))
  fs.writeFileSync(path.join(profile, 'codex.cmd'), '@echo off\r\nnode "%~dp0fixture.cjs" %*\r\n')
  fs.writeFileSync(path.join(profile, 'codex'), '#!/bin/sh\nexec node "$(dirname "$0")/fixture.cjs" "$@"\n', { mode: 0o700 })
  fs.writeFileSync(path.join(profile, 'fixture.cjs'), `
    if (process.env.CODEX_HOME !== __dirname || process.argv[2] !== 'app-server') process.exit(1)
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') {
        console.log(JSON.stringify({ id, result: {} }))
      } else if (method === 'model/list') {
        const result = params?.cursor === 'page-2'
          ? { data: [{ id: 'gpt-6.2-sol' }] }
          : { data: [{ id: 'gpt-6.3-astra' }], nextCursor: 'page-2' }
        if (!params || (params.cursor !== 'page-2' && Object.keys(params).length)) process.exit(1)
        console.log(JSON.stringify({ id, result }))
      }
    })
  `)
  process.env.PATH = profile + path.delimiter + previousPath
  const accounts = new ChatGptAccounts({ profile })
  assert.deepEqual(await accounts.models(), [{ id: 'gpt-6.3-astra' }, { id: 'gpt-6.2-sol' }])
})
