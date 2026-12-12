import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { effectiveChatGpt, ModelCatalog, parseCatalog } from '../src/catalog.js'
import { routedModels } from '../src/bootstrap.js'
import { defaults } from '../src/config.js'
import { decide } from '../src/routing.js'

const settings = defaults.chatgpt
const model = (id, supportedReasoningEfforts, extra) => ({ id, supportedReasoningEfforts, ...extra })
const items = [
  model('gpt-6.9-astra', ['medium']),
  model('gpt-6.10-astra', ['persistent', 'ultra', { reasoningEffort: 'max' }, 'low', { reasoningEffort: 'high' }], { displayName: 'GPT-6.10-Astra' }),
  model('gpt-7-astra', ['max'], { hidden: true }),
  model('gpt-6.4-sol', ['medium', 'high']),
  model('gpt-6.1-luna', ['low', 'max']),
  model('gpt-6-nova', ['max']),
  model('gpt-6-preview-astra', ['max']),
]

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-catalog-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return home
}

test('catalog filters models and efforts and selects the numerically newest version per family', () => {
  const parsed = parseCatalog(items)
  assert.deepEqual(parsed, [
    { id: 'gpt-6.9-astra', efforts: ['medium'] },
    { id: 'gpt-6.10-astra', efforts: ['low', 'high', 'max'] },
    { id: 'gpt-6.4-sol', efforts: ['medium', 'high'] },
    { id: 'gpt-6.1-luna', efforts: ['low', 'max'] },
  ])
  const current = effectiveChatGpt(settings, parsed)
  assert.deepEqual(Object.keys(current.models), ['gpt-6.4-sol', 'gpt-6.10-astra', 'gpt-6.1-luna'])
  assert.deepEqual(current.models['gpt-6.10-astra'], ['low', 'high', 'max'])
  assert.equal(current.names['gpt-6.10-astra'], 'GPT-6.10 Astra')
  assert.deepEqual(current.windows, { 'gpt-6.10-astra': 272000, 'gpt-6.1-luna': 272000 })
  for (const former of ['gpt-6.9-astra', 'gpt-6-astra', 'gpt-6-2-astra', 'gpt-6.3-astra']) {
    assert.equal(current.aliases.get(former), 'gpt-6.10-astra')
  }
  assert.equal(current.aliases.get('gpt-6-luna'), 'gpt-6.1-luna')
  assert.equal(current.aliases.get('gpt-7-astra'), undefined)
  assert.equal(current.aliases.get('gpt-6-nova'), undefined)
})

test('configured family order, effort cap and context window apply to the automatic table', () => {
  const current = effectiveChatGpt({
    ...settings, families: ['luna', 'astra'], effortCap: { astra: 'high' },
    familyWindows: { ...settings.familyWindows, astra: 300000 },
  }, parseCatalog(items))
  assert.deepEqual(Object.keys(current.models), ['gpt-6.1-luna', 'gpt-6.10-astra'])
  assert.deepEqual(current.models['gpt-6.10-astra'], ['low', 'high'])
  assert.equal(current.windows['gpt-6.10-astra'], 300000)
  assert.equal(current.aliases.get('gpt-6.2-sol'), undefined)
})

test('loads fallback and saves and reloads a derived catalog in temporary Eddy state', t => {
  const home = tempHome(t)
  const cache = new ModelCatalog(home, settings)
  const cfg = { ...defaults, get chatgpt() { return cache.current } }
  assert.deepEqual(Object.keys(cache.current.models), ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6-luna'])
  assert.deepEqual(cache.current.models['gpt-6.3-astra'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(cache.current.aliases.get('gpt-6.2-astra'), 'gpt-6.3-astra')
  assert.equal(routedModels(cfg, [])[1].name, 'GPT-6.3 Astra')
  cache.save(items)
  assert.equal(routedModels(cfg, [])[1].name, 'GPT-6.10 Astra')
  assert.deepEqual(decide({ model: 'gpt-6-luna@max' }, cfg), { provider: 'chatgpt', model: 'gpt-6.1-luna', effort: 'max' })
  assert.deepEqual(routedModels(cfg, ['gpt-6.2-sol@high']).at(-1), {
    model: 'gpt-6.4-sol@high', name: 'GPT-6.4 Sol \u00b7 high', contextWindow: undefined,
  })
  const file = JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))
  assert.ok(Number.isFinite(file.fetchedAt))
  assert.deepEqual(file.models, parseCatalog(items))
  assert.deepEqual(new ModelCatalog(home, settings).current, cache.current)
  assert.throws(() => cache.save([model('gpt-7-astra', {})]))
  assert.deepEqual(new ModelCatalog(home, settings).current, cache.current)
  fs.writeFileSync(path.join(home, 'models.json'), '{')
  const warnings = []
  assert.deepEqual(new ModelCatalog(home, settings, message => warnings.push(message)).current, effectiveChatGpt(settings))
  assert.match(warnings[0], /^WARN/)
})

test('a config.json override replaces the automatic table verbatim', t => {
  const home = tempHome(t)
  const models = { 'gpt-6.2-astra': ['max', 'low'], 'custom-model': ['custom'] }
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ chatgpt: { models, effortCap: { astra: 'high' } } }))
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { effectiveChatGpt, parseCatalog } from './src/catalog.js'
    import { loadConfig } from './src/config.js'
    const settings = loadConfig().chatgpt
    const catalog = parseCatalog(${JSON.stringify(items)})
    const result = effectiveChatGpt(settings, catalog)
    console.log(JSON.stringify(result.models))
  `], { cwd: new URL('..', import.meta.url), env: { ...process.env, EDDY_HOME: home }, encoding: 'utf8' })
  assert.deepEqual(JSON.parse(output), models)
})

test('a model list with none of our families keeps the last catalog', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-catalog-empty-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const catalog = new ModelCatalog(home, defaults.chatgpt)
  const before = catalog.current.models
  assert.throws(() => catalog.save([{ id: 'gpt-7-nova', supportedReasoningEfforts: ['low'] }]), /no known models/)
  assert.deepEqual(catalog.current.models, before)
  assert.equal(fs.existsSync(path.join(home, 'models.json')), false)
})
