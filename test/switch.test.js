import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const switchUrl = new URL('../src/switch.js', import.meta.url).href

test('CLI connection is idempotent and restores only unchanged Eddy settings', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy home '))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const state = path.join(home, 'eddy')
  const claude = path.join(home, 'claude')
  const settings = path.join(claude, 'settings.json')
  fs.mkdirSync(path.join(state, 'certs'), { recursive: true })
  fs.mkdirSync(claude)
  fs.writeFileSync(path.join(state, 'certs', 'ca.pem'), 'fixture')
  const env = { ...process.env, EDDY_HOME: state, CLAUDE_CONFIG_DIR: claude, HOME: home, USERPROFILE: home }
  const run = source => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    'const m = await import(' + JSON.stringify(switchUrl) + '); console.log(JSON.stringify(' + source + '))'],
    { env, encoding: 'utf8' }))
  const read = () => JSON.parse(fs.readFileSync(settings, 'utf8'))
  const write = json => fs.writeFileSync(settings, JSON.stringify(json))
  const otherPlugin = path.join(home, 'other-plugin')
  write({ env: { HTTPS_PROXY: 'http://127.0.0.1:8790', KEEP: '1', CLAUDE_CODE_PLUGIN_DIRS: otherPlugin }, hooks: {} })
  const connection = run("m.connect('cli')")
  assert.ok(fs.existsSync(connection.backup))
  assert.equal(read().env.HTTPS_PROXY, 'http://127.0.0.1:8890')
  assert.equal(read().env.EDDY_HOME, state)
  assert.equal(read().env.EDDY_NODE, process.execPath)
  // An existing plugin folder stays, Eddy's mod is appended.
  const dirs = read().env.CLAUDE_CODE_PLUGIN_DIRS.split(path.delimiter)
  assert.equal(dirs[0], otherPlugin)
  assert.ok(dirs[1].endsWith('mod'))
  assert.equal(run("m.connect('cli')").alreadyConnected, true)
  const updated = read()
  updated.env.KEEP = '2'
  updated.env.NODE_EXTRA_CA_CERTS = 'user-edited.pem'
  write(updated)
  run("m.disconnect('cli')")
  assert.deepEqual(read(), { env: { HTTPS_PROXY: 'http://127.0.0.1:8790', KEEP: '2', CLAUDE_CODE_PLUGIN_DIRS: otherPlugin, NODE_EXTRA_CA_CERTS: 'user-edited.pem' }, hooks: {} })
  assert.equal(run('m.where()').cliProxy, 'http://127.0.0.1:8790')
})

test('fresh connection works without settings.json', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-home-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const state = path.join(home, 'eddy')
  const claude = path.join(home, 'claude')
  fs.mkdirSync(path.join(state, 'certs'), { recursive: true })
  fs.writeFileSync(path.join(state, 'certs', 'ca.pem'), 'fixture')
  execFileSync(process.execPath, ['--input-type=module', '-e',
    'const m = await import(' + JSON.stringify(switchUrl) + '); m.connect("cli"); m.disconnect("cli")'],
    { env: { ...process.env, EDDY_HOME: state, CLAUDE_CONFIG_DIR: claude } })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'))), {})
})
