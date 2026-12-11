// Decides where a model call goes. A routed model is named by the request's `model` (an agent file
// writes e.g. `gpt-6.2-sol@high`) or by an Eddy marker at the top of a user message.

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g
const MARKER = /^\s*\[\[\s*(?:eddy|gpt)\s*:\s*([A-Za-z0-9._:/\-]+)\s*(?:@\s*([A-Za-z]+))?\s*\]\]/
const WORKFLOW_TASK = /^\s*\[Workflow harness — computed task\][^\n]*\n/
const MINTED_MESSAGE_ID = /^msg_(?:eddy_)?[0-9a-f]{24}$/

export const THREAD_UNSUPPORTED = {
  type: 'error',
  error: {
    type: 'invalid_request_error',
    message: 'thread: unsupported request — eddy routes this model to a provider without server-side threads; resend stateless',
    details: { error_code: 'thread_unsupported_request' },
  },
}

/** The marker near the top of the conversation, if any: { name, effort? }, name lowercased. */
export function scanMarker(body) {
  const messages = body?.messages
  if (!Array.isArray(messages)) return null
  let seen = 0
  for (const m of messages) {
    if (m?.role !== 'user') continue
    if (++seen > 5) break
    const c = m.content
    const parts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text ?? '') : []
    const framed = parts.map((p) => p.replace(REMINDER, '')).find((p) => WORKFLOW_TASK.test(p))
    const hit = MARKER.exec(parts.join(' ').replace(REMINDER, '')) ?? (framed ? MARKER.exec(framed.replace(WORKFLOW_TASK, '')) : null)
    if (hit) return { name: hit[1].toLowerCase(), ...(hit[2] ? { effort: hit[2].toLowerCase() } : {}) }
  }
  return null
}

const SUCCESSORS = { 'gpt-6.1-sol': 'gpt-6.2-sol', 'gpt-6-astra': 'gpt-6.2-astra' }

/** Model ids by every name they answer to: the id itself and its dashed form (agent names). */
function aliasTable(models) {
  const table = new Map()
  for (const id of Object.keys(models)) {
    table.set(id, id)
    table.set(id.replace(/\./g, '-'), id)
  }
  // Desktop may resume a session (or an agent file may name) a model since replaced.
  for (const [former, current] of Object.entries(SUCCESSORS)) {
    if (!table.has(current) || table.has(former)) continue
    table.set(former, current)
    table.set(former.replace(/\./g, '-'), current)
  }
  return table
}

function clampEffort(effort, allowed, clamp) {
  let e = clamp[effort] ?? effort
  if (!allowed?.length) return e
  if (allowed.includes(e)) return e
  const index = EFFORTS.indexOf(e)
  // Highest allowed level not above the asked one, else the lowest allowed.
  const below = allowed.filter((a) => EFFORTS.indexOf(a) <= index).sort((a, b) => EFFORTS.indexOf(b) - EFFORTS.indexOf(a))
  return below[0] ?? allowed[0]
}

/**
 * { provider: 'anthropic' } or { provider: 'chatgpt', model, effort } or { refuse: message }.
 */
export function decide(body, cfg) {
  const requested = typeof body?.model === 'string' ? body.model : ''
  const models = cfg.chatgpt?.models ?? {}
  const aliases = aliasTable(models)
  const marker = scanMarker(body)
  const [base, suffix] = requested.split('@')
  const name = marker ? marker.name : base.toLowerCase()
  const model = aliases.get(name) ?? aliases.get(base.toLowerCase())
  const matchedMarker = aliases.has(name) ? marker : null
  if (model) {
    const asked = matchedMarker?.effort ?? suffix ?? body?.output_config?.effort ?? cfg.chatgpt.defaultEffort ?? 'high'
    return { provider: 'chatgpt', model, effort: clampEffort(asked.toLowerCase(), models[model], cfg.effortClamp ?? {}) }
  }
  // An unknown marker (a tier word like `standard`, or a Claude name) is not ours: the request
  // stays with the model it names. An unknown non-Claude model id is refused by name instead of
  // reaching Anthropic as a confusing 404.
  if (requested && !/^claude-/.test(base) && !requested.startsWith('anthropic')) {
    return { refuse: `eddy: no provider for model "${requested}"` }
  }
  return { provider: 'anthropic' }
}

/** For a routed request: "refuse" a thread continue, "strip" other thread fields, or "none". */
export function threadDecision(body) {
  const thread = body?.thread
  if (!thread || typeof thread !== 'object') return 'none'
  return thread.type === 'continue' ? 'refuse' : 'strip'
}

/** An Anthropic-bound continue of an answer a translator minted: Anthropic has no such thread. */
export function continuesTranslatedTurn(body) {
  const thread = body?.thread
  return !!thread && thread.type === 'continue' && typeof thread.previous_message_id === 'string' && MINTED_MESSAGE_ID.test(thread.previous_message_id)
}
