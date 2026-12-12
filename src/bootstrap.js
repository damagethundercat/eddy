import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

export const CLI_BOOTSTRAP = '/api/claude_cli/bootstrap'
export const isPickerPath = pathname => /^\/(?:edge-api|api)\/bootstrap(?:\/|$)/.test(pathname)

export function agentModelIds(dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'agents')) {
  const ids = new Set()
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    try {
      const markdown = fs.readFileSync(path.join(dir, entry.name), 'utf8').replace(/^\uFEFF/, '')
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1]
      const model = /^model:[ \t]*['"]?([\w./:-]+(?:@[a-z]+)?)/m.exec(frontmatter ?? '')?.[1]
      if (model) ids.add(model)
    } catch {}
  }
  return [...ids]
}

export function routedModels(cfg, agents = agentModelIds()) {
  const { models, names, windows, aliases } = cfg.chatgpt
  const choices = new Set(Object.keys(models))
  for (const id of agents) {
    const [base, effort] = id.split('@')
    const model = aliases.get(base)
    if (model && effort) choices.add(model + '@' + effort)
  }
  return [...choices].map(id => {
    const [base, effort] = id.split('@')
    const label = names?.[base] ?? base
    return { model: id, name: effort ? label + ' \u00b7 ' + effort : label, contextWindow: windows?.[base] }
  })
}

const decompress = {
  gzip: zlib.gunzipSync, 'x-gzip': zlib.gunzipSync, br: zlib.brotliDecompressSync,
  deflate: zlib.inflateSync, zstd: zlib.zstdDecompressSync,
}
export function decode(buffer, encoding) {
  const key = String(encoding ?? '').trim().toLowerCase()
  return Object.hasOwn(decompress, key) && decompress[key] ? decompress[key](buffer) : buffer
}

export function injectCli(json, models) {
  const existing = Array.isArray(json.additional_model_options) ? json.additional_model_options : []
  const known = new Set(existing.map(entry => entry?.model))
  const windows = { ...json.auto_compact_windows }
  for (const { model, name, contextWindow } of models) {
    if (known.has(model)) continue
    existing.push({ model, name, description: name, ...(contextWindow ? { contextWindow } : {}) })
    if (contextWindow) windows[model] = Math.min(contextWindow, 1000000)
    known.add(model)
  }
  json.additional_model_options = existing
  json.auto_compact_windows = windows
  return json
}

export function injectPicker(json, models, levelsOf) {
  if (!Array.isArray(json.model_selector_config)) return 0
  let added = 0
  for (const view of json.model_selector_config) {
    if (!['code', 'ccd', 'ccr', 'cowork'].includes(view?.id) || !Array.isArray(view.models)) continue
    const effortOptions = view.models.find(model => model?.id?.startsWith('claude-') && !model.disabled)?.thinking?.effort_options
    if (!view.models.some(model => model?.id?.startsWith('claude-'))) continue
    const known = new Set(view.models.map(model => model?.id))
    for (const { model, name, contextWindow } of models) {
      if (known.has(model) || model.includes('@')) continue
      const permitted = levelsOf(model)
      const choices = Array.isArray(effortOptions) ? effortOptions.filter(option => !permitted || permitted.includes(option.id)) : []
      const preferred = choices.find(option => option.id === 'high') ?? choices.at(-1)
      const entry = { id: model, name, section: 'main' }
      if (contextWindow) entry.context_window = contextWindow
      if (preferred) {
        entry.thinking = { effort_options: choices.map(option => ({ ...option, recommended: option.id === preferred.id })) }
      }
      view.models.push(entry)
      known.add(model)
      if (contextWindow) {
        for (const key of ['context_window_by_model', 'contextWindowByModel']) {
          if (view[key] && typeof view[key] === 'object') view[key][model] = contextWindow
        }
      }
      added++
    }
  }
  return added
}
