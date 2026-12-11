import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const switchUrl = new URL('../src/switch.js', import.meta.url).href

/** A throwaway home: Eddy state, Claude Code settings and the Desktop config library all inside it. */
function sandbox(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy home '))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const state = path.join(home, 'eddy')
  const claude = path.join(home, 'claude')
  fs.mkdirSync(path.join(state, 'certs'), { recursive: true })
  fs.writeFileSync(path.join(state, 'certs', 'ca.pem'), 'fixture')
  const env = { ...process.env, EDDY_HOME: state, CLAUDE_CONFIG_DIR: claude, HOME: home, USERPROFILE: home, LOCALAPPDATA: home }
  const run = source => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    'const m = await import(' + JSON.stringify(switchUrl) + '); console.log(JSON.stringify(' + source + ') ?? "null")'],
    { env, encoding: 'utf8' }))
  const settings = path.join(claude, 'settings.json')
  const library = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude-3p', 'configLibrary') : path.join(home, 'Claude-3p', 'configLibrary')
  const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)) }
  return { home, state, claude, settings, library, run, json, write }
}

test('CLI connection is idempotent and restores only unchanged Eddy settings', (t) => {
  const { settings, run, json, write } = sandbox(t)
  write(settings, { env: { HTTPS_PROXY: 'http://127.0.0.1:8790', KEEP: '1' }, hooks: {} })
  const connection = run("m.connect('cli')")
  assert.ok(fs.existsSync(connection.backup))
  assert.equal(json(settings).env.HTTPS_PROXY, 'http://127.0.0.1:8890')
  assert.equal(run("m.connect('cli')").alreadyConnected, true)
  const updated = json(settings)
  updated.env.KEEP = '2'
  updated.env.NODE_EXTRA_CA_CERTS = 'user-edited.pem'
  write(settings, updated)
  run("m.disconnect('cli')")
  assert.deepEqual(json(settings), { env: { HTTPS_PROXY: 'http://127.0.0.1:8790', KEEP: '2', NODE_EXTRA_CA_CERTS: 'user-edited.pem' }, hooks: {} })
  assert.equal(run('m.where()').cliProxy, 'http://127.0.0.1:8790')
})

test('the mod is appended to existing plugin folders, with the Node and state paths, and taken out again', (t) => {
  const { home, state, settings, run, json, write } = sandbox(t)
  const other = path.join(home, 'other-plugin')
  write(settings, { env: { CLAUDE_CODE_PLUGIN_DIRS: other } })
  run("m.connect('mod')")
  const env = json(settings).env
  assert.equal(env.EDDY_HOME, state)
  assert.equal(env.EDDY_NODE, process.execPath)
  assert.equal(env.HTTPS_PROXY, undefined, 'the mod alone does not route the terminal')
  const dirs = env.CLAUDE_CODE_PLUGIN_DIRS.split(path.delimiter)
  assert.equal(dirs[0], other)
  assert.ok(dirs[1].endsWith('mod'))
  // A folder added while connected stays; only Eddy's entry goes.
  const later = path.join(home, 'later-plugin')
  write(settings, { env: { ...env, CLAUDE_CODE_PLUGIN_DIRS: [...dirs, later].join(path.delimiter) } })
  run("m.disconnect('mod')")
  assert.deepEqual(json(settings), { env: { CLAUDE_CODE_PLUGIN_DIRS: [other, later].join(path.delimiter) } })
})

test('Desktop without a profile gets one made for Eddy, removed again on disconnect', (t) => {
  const { library, run, json } = sandbox(t)
  const result = run("m.connect('desktop', undefined, { requireTrust: false })")
  assert.equal(result.createdDesktopProfile, true)
  const meta = json(path.join(library, '_meta.json'))
  assert.match(meta.appliedId, /^[a-f0-9-]{36}$/, 'Desktop takes only a lowercase UUID')
  assert.deepEqual(json(path.join(library, meta.appliedId + '.json')), { egressProxyUrl: 'http://127.0.0.1:8890' })
  assert.equal(run('m.where()').desktopProxy, 'http://127.0.0.1:8890')
  assert.equal(run("m.connect('desktop', undefined, { requireTrust: false })").alreadyConnected, true)
  run("m.disconnect('desktop')")
  assert.equal(fs.existsSync(path.join(library, '_meta.json')), false)
  assert.equal(fs.existsSync(path.join(library, meta.appliedId + '.json')), false)
})

test('an existing Desktop profile keeps its own values', (t) => {
  const { library, run, json, write } = sandbox(t)
  const id = '11111111-2222-3333-4444-555555555555'
  write(path.join(library, '_meta.json'), { appliedId: id, other: 1 })
  write(path.join(library, id + '.json'), { inferenceProvider: 'x', egressProxyUrl: 'http://corp:3128' })
  assert.equal(run("m.connect('desktop', undefined, { requireTrust: false })").createdDesktopProfile, undefined)
  assert.equal(json(path.join(library, id + '.json')).egressProxyUrl, 'http://127.0.0.1:8890')
  run("m.disconnect('desktop')")
  assert.deepEqual(json(path.join(library, id + '.json')), { inferenceProvider: 'x', egressProxyUrl: 'http://corp:3128' })
  assert.deepEqual(json(path.join(library, '_meta.json')), { appliedId: id, other: 1 })
})

test('fresh connection works without settings.json', (t) => {
  const { settings, run, json } = sandbox(t)
  run("m.connect('cli')")
  run("m.disconnect('cli')")
  assert.deepEqual(json(settings), {})
})

test('the Sol agent is installed once and removed only while unedited', (t) => {
  const { claude, run } = sandbox(t)
  assert.equal(run('m.installAgent()').installed, true)
  assert.equal(run('m.installAgent()').installed, false)
  assert.equal(run('m.removeAgent()'), true)
  run('m.installAgent()')
  fs.appendFileSync(path.join(claude, 'agents', 'eddy-sol.md'), '\nmine\n')
  assert.equal(run('m.removeAgent()'), false)
})
