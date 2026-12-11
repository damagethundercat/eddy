// Reads token usage and the stop reason out of an Anthropic Messages response while it streams
// through, without holding the client up. Handles SSE and plain JSON, compressed or not.
import zlib from 'node:zlib'

const MAX_JSON_BYTES = 8 * 1024 * 1024

function decoderFor(encoding) {
  const e = String(encoding || '').toLowerCase().trim()
  if (e === 'gzip' || e === 'x-gzip') return zlib.createGunzip()
  if (e === 'br') return zlib.createBrotliDecompress()
  if (e === 'deflate') return zlib.createInflate()
  if (e === 'zstd' && typeof zlib.createZstdDecompress === 'function') return zlib.createZstdDecompress()
  if (!e || e === 'identity') return null
  return undefined // unknown encoding: give up on usage, never on the response
}

export class UsageTap {
  constructor(headers) {
    this.usage = { input: 0, cached: 0, cacheWrite: 0, output: 0 }
    this.stopReason = undefined
    this.error = undefined
    this.sse = String(headers['content-type'] || '').includes('text/event-stream')
    this.text = ''
    this.jsonBytes = 0
    this.done = false
    const decoder = decoderFor(headers['content-encoding'])
    this.disabled = decoder === undefined
    this.decoder = decoder || null
    if (this.decoder) {
      this.decoder.on('data', (chunk) => this.consume(chunk))
      this.decoder.on('error', () => { this.disabled = true })
    }
  }

  write(chunk) {
    if (this.disabled) return
    if (this.decoder) this.decoder.write(chunk)
    else this.consume(chunk)
  }

  end() {
    return new Promise((resolve) => {
      const finish = () => {
        if (!this.sse) this.parseJson()
        else this.parseLines(true)
        resolve(this)
      }
      if (this.decoder && !this.disabled) {
        this.decoder.once('end', finish)
        this.decoder.once('error', finish)
        this.decoder.end()
      } else finish()
    })
  }

  consume(chunk) {
    const s = chunk.toString('utf8')
    if (this.sse) {
      this.text += s
      this.parseLines(false)
    } else if (this.jsonBytes < MAX_JSON_BYTES) {
      this.jsonBytes += chunk.length
      this.text += s
    }
  }

  parseLines(final) {
    let index
    while ((index = this.text.indexOf('\n')) !== -1) {
      const lineText = this.text.slice(0, index).replace(/\r$/, '')
      this.text = this.text.slice(index + 1)
      if (lineText.startsWith('data:')) this.event(lineText.slice(5).trim())
    }
    if (final && this.text.startsWith('data:')) this.event(this.text.slice(5).trim())
  }

  event(data) {
    if (!data || data === '[DONE]') return
    let json
    try { json = JSON.parse(data) } catch { return }
    if (json.type === 'message_start' && json.message?.usage) this.take(json.message.usage)
    else if (json.type === 'message_delta') {
      if (json.usage) this.take(json.usage)
      if (json.delta?.stop_reason) this.stopReason = json.delta.stop_reason
    } else if (json.type === 'error') this.error = json.error?.message || 'stream error'
  }

  parseJson() {
    if (!this.text) return
    let json
    try { json = JSON.parse(this.text) } catch { return }
    if (json.usage) this.take(json.usage)
    if (json.stop_reason) this.stopReason = json.stop_reason
    if (typeof json.input_tokens === 'number') this.usage.input = json.input_tokens // count_tokens
    if (json.type === 'error') this.error = json.error?.message
  }

  take(u) {
    if (typeof u.input_tokens === 'number') this.usage.input = u.input_tokens
    if (typeof u.cache_read_input_tokens === 'number') this.usage.cached = u.cache_read_input_tokens
    if (typeof u.cache_creation_input_tokens === 'number') this.usage.cacheWrite = u.cache_creation_input_tokens
    if (typeof u.output_tokens === 'number') this.usage.output = u.output_tokens
  }
}
export function addUsage(totals, record) {
  if (record.status !== 200 || record.kind !== 'messages' || !record.usage) return
  if (record.provider !== 'anthropic' && record.provider !== 'chatgpt') return
  const row = totals[record.provider] ??= { requests: 0, input: 0, cached: 0, cacheWrite: 0, output: 0 }
  row.requests++
  for (const key of ['input', 'cached', 'cacheWrite', 'output']) {
    const value = record.usage[key]
    if (Number.isFinite(value) && value >= 0) row[key] += value
  }
}
