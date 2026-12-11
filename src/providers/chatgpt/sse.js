// Decode SSE records without assuming that a network chunk ends on a line boundary.
export class SseParser {
  buffer = ''
  data = []
  sawDone = false

  feed(chunk) {
    this.buffer += chunk
    const events = []
    while (true) {
      const newline = this.buffer.indexOf('\n')
      if (newline === -1) break
      const line = this.buffer.slice(0, newline).replace(/\r$/, '')
      this.buffer = this.buffer.slice(newline + 1)
      if (line.startsWith('data:')) this.data.push(line.slice(5).replace(/^ /, ''))
      if (line || !this.data.length) continue
      const payload = this.data.join('\n')
      this.data = []
      if (payload === '[DONE]') this.sawDone = true
      else events.push(JSON.parse(payload))
    }
    return events
  }
}
