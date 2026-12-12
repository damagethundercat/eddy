import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const FALLBACK = ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6-luna']
  .map(id => ({ id, efforts: EFFORTS }))
const LEGACY_IDS = ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-5.6-luna']
const FAMILIES = ['sol', 'astra', 'terra', 'luna']

function parseId(id) {
  if (typeof id !== 'string') return null
  const match = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(id)
  return match && { version: match[1], family: match[2] }
}

function compareVersions(a, b) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

export function parseCatalog(items) {
  return items.flatMap(item => {
    const parsed = parseId(item?.id)
    if (item?.hidden || !parsed || !FAMILIES.includes(parsed.family)) return []
    const supported = (item.supportedReasoningEfforts ?? []).map(e => typeof e === 'string' ? e : e?.reasoningEffort)
    return [{ id: item.id, efforts: EFFORTS.filter(e => supported.includes(e)) }]
  })
}

function newestByFamily(ids, families) {
  const newest = new Map()
  for (const id of ids) {
    const parsed = parseId(id)
    if (!parsed || !families.includes(parsed.family)) continue
    const previous = newest.get(parsed.family)
    if (!previous || compareVersions(parsed.version, previous.version) > 0) {
      newest.set(parsed.family, { id, ...parsed })
    }
  }
  return newest
}

export function effectiveChatGpt(settings, catalog = FALLBACK) {
  const { families, familyWindows, effortCap } = settings
  const override = Object.hasOwn(settings, 'models')
  const table = new Map(catalog.map(({ id, efforts }) => [id, efforts]))
  const newest = newestByFamily(override ? Object.keys(settings.models) : [...table.keys()], override ? FAMILIES : families)
  const models = override ? settings.models : {}
  for (const family of override ? [] : families) {
    const choice = newest.get(family)
    if (!choice) continue
    const cap = EFFORTS.indexOf(effortCap?.[family])
    models[choice.id] = table.get(choice.id).filter(e => cap < 0 || EFFORTS.indexOf(e) <= cap)
  }

  const names = {}
  const windows = {}
  const aliases = new Map()
  const addAlias = (id, target) => {
    aliases.set(id, target)
    aliases.set(id.replace(/\./g, '-'), target)
  }
  for (const id of [...table.keys(), ...FALLBACK.map(model => model.id), ...LEGACY_IDS]) {
    const parsed = parseId(id)
    const choice = parsed && newest.get(parsed.family)
    if (choice && compareVersions(parsed.version, choice.version) < 0) addAlias(id, choice.id)
  }
  for (const id of Object.keys(models)) {
    addAlias(id, id)
    const parsed = parseId(id)
    if (!parsed) continue
    const { version, family } = parsed
    names[id] = `GPT-${version} ${family[0].toUpperCase()}${family.slice(1)}`
    if (Object.hasOwn(familyWindows, family)) windows[id] = familyWindows[family]
  }
  return {
    ...settings, models, aliases,
    names: override ? { ...names, ...settings.names } : names,
    windows: override ? { ...windows, ...settings.windows } : windows,
  }
}

export class ModelCatalog {
  constructor(home, settings, log = () => {}) {
    this.file = path.join(home, 'models.json')
    this.settings = settings
    let models
    try {
      const cache = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!Number.isFinite(cache.fetchedAt) || !Array.isArray(cache.models) || !cache.models.length ||
          !cache.models.every(m => parseId(m?.id) && Array.isArray(m.efforts) && m.efforts.every(e => EFFORTS.includes(e)))) {
        throw new Error('invalid cache')
      }
      models = cache.models
    } catch (error) {
      if (error.code !== 'ENOENT') log(`WARN could not load model catalog: ${error.code ?? 'invalid cache'}`)
    }
    this.current = effectiveChatGpt(settings, models)
  }

  save(items) {
    const models = parseCatalog(items)
    // A list with none of our families (an outage or a renamed scheme) must not empty the picker.
    if (!models.length) throw new Error('Codex model list has no known models')
    const current = effectiveChatGpt(this.settings, models)
    const temp = this.file + '.' + randomUUID() + '.tmp'
    try {
      fs.writeFileSync(temp, JSON.stringify({ fetchedAt: Date.now(), models }) + '\n', { mode: 0o600, flag: 'wx' })
      fs.renameSync(temp, this.file)
    } finally {
      fs.rmSync(temp, { force: true })
    }
    this.current = current
  }
}
