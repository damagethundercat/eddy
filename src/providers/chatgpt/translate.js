import { createHash, randomBytes } from 'node:crypto'

const blocks = content => typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? []
const digest = value => createHash('sha256').update(value).digest('hex')
const textOf = content => blocks(content).filter(block => block.type === 'text').map(block => block.text).join('\n')
const toolName = name => /^[\w-]{1,64}$/.test(name) ? name : 'eddy_' + digest(name).slice(0, 40)
const toolDefinitions = req => (req.tools ?? []).filter(tool => typeof tool.name === 'string' && tool.input_schema)

export function toolNameRestoreMap(req) {
  return new Map(toolDefinitions(req).map(tool => [toolName(tool.name), tool.name]))
}

function inputImage(block) {
  const { source } = block
  if (source?.type === 'url') return { type: 'input_image', image_url: source.url, detail: 'auto' }
  if (source?.type === 'base64') {
    return { type: 'input_image', image_url: 'data:' + source.media_type + ';base64,' + source.data, detail: 'auto' }
  }
  throw new Error('Unsupported image source')
}

function document(block) {
  const source = block.source
  if (source?.type === 'text') return { type: 'input_text', text: source.data }
  if (source?.type === 'base64' && source.media_type === 'application/pdf') {
    return { type: 'input_file', filename: block.title || 'document.pdf', file_data: 'data:application/pdf;base64,' + source.data }
  }
  if (source?.type === 'url') return { type: 'input_file', file_url: source.url }
  throw new Error('Unsupported document source')
}

function messageInput(message) {
  const input = []
  const role = message.role === 'assistant' ? 'assistant' : 'user'
  let content = []
  const flush = () => {
    if (!content.length) return
    input.push({ type: 'message', role, content })
    content = []
  }
  for (const block of blocks(message.content)) {
    switch (block.type) {
      case 'text':
        if (block.text) content.push({ type: role === 'assistant' ? 'output_text' : 'input_text', text: block.text })
        break
      case 'image':
        content.push(inputImage(block))
        break
      case 'document':
        content.push(document(block))
        break
      case 'tool_use':
        flush()
        input.push({ type: 'function_call', call_id: block.id, name: toolName(block.name), arguments: JSON.stringify(block.input ?? {}) })
        break
      case 'tool_result': {
        flush()
        const result = blocks(block.content)
        const output = result.flatMap(part => {
          if (part.type === 'image') return [inputImage(part)]
          if (part.type === 'text') return [{ type: 'input_text', text: part.text }]
          if (part.type === 'document') return [document(part)]
          return []
        })
        if (block.is_error) output.unshift({ type: 'input_text', text: 'Tool reported an error.' })
        input.push({ type: 'function_call_output', call_id: block.tool_use_id, output: output.length ? output : '' })
        break
      }
    }
  }
  flush()
  return input
}

export function toResponsesRequest(req, { model, effort, session }) {
  const tools = toolDefinitions(req).map(tool => ({
    type: 'function', name: toolName(tool.name), description: tool.description ?? '',
    parameters: tool.input_schema, strict: false,
  }))
  const choice = req.tool_choice?.type
  let toolChoice = choice === 'any' && tools.length ? 'required' : choice === 'none' ? 'none' : 'auto'
  if (choice === 'tool' && tools.some(tool => tool.name === toolName(req.tool_choice.name))) {
    toolChoice = { type: 'function', name: toolName(req.tool_choice.name) }
  }
  const format = req.output_config?.format
  return {
    model,
    instructions: textOf(req.system).split('\n').filter(line => !line.startsWith('x-anthropic-billing-header:')).join('\n').trim() || 'Follow the conversation and use the available tools when needed.',
    input: (req.messages ?? []).flatMap(messageInput),
    tools,
    tool_choice: toolChoice,
    parallel_tool_calls: req.tool_choice?.disable_parallel_tool_use !== true,
    reasoning: { effort },
    ...(format?.type === 'json_schema' && format.schema
      ? { text: { format: { type: 'json_schema', name: 'response', schema: format.schema, strict: false } } }
      : {}),
    ...(session ? { prompt_cache_key: digest(session) } : {}),
    stream: true,
    store: false,
  }
}

export function estimateTokens(req) {
  return Math.ceil(Buffer.byteLength(JSON.stringify([req.system, req.messages, req.tools])) / 4)
}

export function responseUsage(usage) {
  const cached = usage?.input_tokens_details?.cached_tokens ?? 0
  return {
    input_tokens: Math.max(0, (usage?.input_tokens ?? 0) - cached),
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
    output_tokens: usage?.output_tokens ?? 0,
  }
}

export function formatSse(type, fields = {}) {
  return 'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n'
}

export function message(model, content, usage, stopReason = 'end_turn') {
  return { id: 'msg_eddy_' + randomBytes(12).toString('hex'), type: 'message', role: 'assistant',
    model, content, stop_reason: stopReason, stop_sequence: null, usage }
}

export function blockEvents(block, index) {
  const data = { index }
  let empty = block
  let delta
  if (block.type === 'text') {
    empty = { type: 'text', text: '' }
    delta = { type: 'text_delta', text: block.text }
  } else if (block.type === 'tool_use') {
    empty = { ...block, input: {} }
    delta = { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
  }
  return formatSse('content_block_start', { ...data, content_block: empty }) +
    (delta ? formatSse('content_block_delta', { ...data, delta }) : '') +
    formatSse('content_block_stop', data)
}

function completedBlocks(item, names) {
  if (item.type === 'message') {
    return (item.content ?? []).flatMap(part => {
      if (part.type === 'output_text' && part.text) return [{ type: 'text', text: part.text }]
      if (part.type === 'refusal' && part.refusal) return [{ type: 'text', text: part.refusal }]
      return []
    })
  }
  if (item.type === 'function_call') {
    let input
    try { input = JSON.parse(item.arguments || '{}') } catch { throw new Error('Invalid tool arguments') }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid tool arguments')
    return [{ type: 'tool_use', id: item.call_id, name: names.get(item.name) ?? item.name, input }]
  }
  return []
}

// Keep a block open for text deltas. Send a tool call only once its JSON is complete.
export class MessageStream {
  constructor(model, estimatedInput, names) {
    this.estimatedInput = estimatedInput
    this.names = names
    this.answer = message(model, [], responseUsage())
    this.openText = null
    this.items = new Set()
    this.started = false
    this.done = false
    this.toolUse = false
  }

  emitStart() {
    if (this.started) return ''
    this.started = true
    const usage = { ...this.answer.usage, input_tokens: this.estimatedInput, output_tokens: 0 }
    return formatSse('message_start', { message: { ...this.answer, content: [], usage, stop_reason: null } })
  }

  text(key, delta) {
    let output = this.emitStart()
    if (this.openText?.key !== key) {
      output += this.closeText()
      const index = this.answer.content.length
      this.answer.content.push({ type: 'text', text: '' })
      this.openText = { key, index }
      output += formatSse('content_block_start', { index, content_block: { type: 'text', text: '' } })
    }
    const { index } = this.openText
    this.answer.content[index].text += delta
    return output + formatSse('content_block_delta', { index, delta: { type: 'text_delta', text: delta } })
  }

  closeText() {
    if (!this.openText) return ''
    const { index } = this.openText
    this.openText = null
    return formatSse('content_block_stop', { index })
  }

  item(item, index) {
    if (!item || this.items.has(index)) return ''
    const hadText = this.openText?.key.startsWith(index + ':')
    let frame = this.closeText()
    this.items.add(index)
    if (hadText && item.type === 'message') return frame
    for (const block of completedBlocks(item, this.names)) {
      frame += this.emitStart() + blockEvents(block, this.answer.content.length)
      this.answer.content.push(block)
      if (block.type === 'tool_use') this.toolUse = true
    }
    return frame
  }

  feed(event) {
    if (this.done) return ''
    switch (event.type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        return this.text(event.output_index + ':' + event.content_index, event.delta)
      case 'response.output_item.done':
        return this.item(event.item, event.output_index)
      case 'response.completed':
      case 'response.incomplete': {
        const result = event.response
        this.answer.usage = responseUsage(result.usage)
        let output = ''
        for (const [index, item] of (result.output ?? []).entries()) output += this.item(item, index)
        this.answer.stop_reason = this.toolUse ? 'tool_use' : event.type === 'response.incomplete' ? 'max_tokens' : 'end_turn'
        this.done = true
        return output + this.emitStart() + this.closeText() + formatSse('message_delta', {
          delta: { stop_reason: this.answer.stop_reason, stop_sequence: null }, usage: this.answer.usage,
        }) + formatSse('message_stop')
      }
      case 'response.failed':
      case 'error':
        throw new Error(event.response?.error?.code ?? event.code ?? 'Responses stream failed')
      default:
        return ''
    }
  }
}
