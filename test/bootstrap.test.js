import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { agentModelIds, decode, injectCli, injectPicker, isPickerPath, routedModels } from '../src/bootstrap.js'
import { effectiveChatGpt } from '../src/catalog.js'
import { defaults } from '../src/config.js'

const cfg = { ...defaults, chatgpt: effectiveChatGpt(defaults.chatgpt) }

test('agent files name routed models with an effort', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-agents-'))
  fs.writeFileSync(path.join(dir, 'sol.md'), '---\nname: sol\nmodel: gpt-6.2-sol@high\n---\nbody')
  fs.writeFileSync(path.join(dir, 'grok.md'), '---\nname: grok\nmodel: grok-4.7@high\n---\nbody')
  const ids = agentModelIds(dir)
  assert.deepEqual(ids.sort(), ['gpt-6.2-sol@high', 'grok-4.7@high'])
  const models = routedModels(cfg, ids)
  assert.deepEqual(models.map((m) => m.model), ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-sol@high'])
  assert.equal(models.at(-1).name, 'GPT-6.2 Sol · high')
})

test('CLI bootstrap gets the models and their compaction windows, once', () => {
  const json = { additional_model_options: [{ model: 'x', name: 'X', description: 'X' }], auto_compact_windows: { x: 200000 } }
  const models = routedModels(cfg, ['gpt-6-luna@max'])
  injectCli(json, models)
  injectCli(json, models)
  assert.equal(json.additional_model_options.length, 1 + models.length)
  assert.ok(!json.additional_model_options.some(entry => entry.model === 'gpt-6.1-sol'))
  assert.equal(json.auto_compact_windows['gpt-6-luna@max'], 272000)
  assert.equal(json.auto_compact_windows.x, 200000)
})

test('picker shows GPT-6.3 Astra with all supported efforts on the Code surface', () => {
  const claude = { id: 'claude-opus-5-5', name: 'Opus', badge: 'new', thinking: { effort_options: ['low', 'medium', 'high', 'xhigh', 'max'].map((id) => ({ id, label: id, ...(id === 'xhigh' ? { recommended: true } : {}) })) } }
  const json = { model_selector_config: [{ id: 'chat', models: [structuredClone(claude)] }, { id: 'code', models: [structuredClone(claude)] }] }
  const added = injectPicker(json, routedModels(cfg, ['gpt-6.2-sol@high', 'gpt-6.1-sol@high']), (m) => cfg.chatgpt.models[m])
  assert.equal(added, 4)
  assert.ok(!json.model_selector_config[1].models.some((m) => m.id.startsWith('gpt-6.1-sol')))
  assert.equal(json.model_selector_config[0].models.length, 1)
  const astra = json.model_selector_config[1].models.find((m) => m.id === 'gpt-6.3-astra')
  assert.equal(astra.name, 'GPT-6.3 Astra')
  assert.equal(astra.badge, undefined)
  assert.deepEqual(astra.thinking.effort_options.map((o) => o.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(astra.thinking.effort_options.find((o) => o.recommended).id, 'high')
  assert.equal(json.model_selector_config[1].models.some((m) => m.id.includes('@')), false)
})

test('paths and encodings', () => {
  assert.equal(isPickerPath('/api/bootstrap'), true)
  assert.equal(isPickerPath('/edge-api/bootstrap/abc'), true)
  assert.equal(isPickerPath('/api/bootstrapping'), false)
  assert.equal(decode(zlib.gzipSync('{"a":1}'), 'gzip').toString(), '{"a":1}')
  assert.equal(decode(zlib.brotliCompressSync('{"a":1}'), 'br').toString(), '{"a":1}')
})
