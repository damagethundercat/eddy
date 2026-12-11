import { randomBytes } from 'node:crypto'
import { blockEvents, formatSse, message, responseUsage } from './providers/chatgpt/translate.js'

export function webSearchQuery(req) {
  const [tool] = req.tools ?? []
  const [request] = req.messages ?? []
  if (req.tools?.length !== 1 || !tool?.type?.startsWith('web_search_') ||
      req.messages?.length !== 1 || request.role !== 'user') return null
  const content = typeof request.content === 'string' ? request.content :
    request.content?.filter(block => block.type === 'text').map(block => block.text).join(' ')
  const query = /^Perform a web search for the query:\s*([\s\S]+)$/.exec(content?.trim() ?? '')?.[1]?.trim()
  if (!query) return null
  return { query, allowedDomains: tool.allowed_domains, blockedDomains: tool.blocked_domains }
}

export function webSearchMessage(model, query, outcome) {
  const toolId = 'srvtoolu_' + randomBytes(12).toString('hex')
  const content = [
    { type: 'server_tool_use', id: toolId, name: 'web_search', input: { query: query.query } },
    { type: 'web_search_tool_result', tool_use_id: toolId,
      content: outcome.hits.map(hit => ({ type: 'web_search_result', title: hit.title, url: hit.url })) },
  ]
  if (outcome.text?.trim()) content.push({ type: 'text', text: outcome.text })
  return message(model, content, { ...responseUsage(), server_tool_use: { web_search_requests: 1 } })
}

export function webSearchSse(answer) {
  const delta = { stop_reason: answer.stop_reason, stop_sequence: null }
  return formatSse('message_start', { message: { ...answer, stop_reason: null, content: [] } }) +
    answer.content.map(blockEvents).join('') +
    formatSse('message_delta', { delta, usage: answer.usage }) + formatSse('message_stop')
}
