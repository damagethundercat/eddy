// The way out when ChatGPT cannot answer: the same request, sent to Anthropic on a Claude model.
// Used per request by the router (ChatGPT failed after its retries) and for every request by the
// safe router (src/safe.js) when the full router keeps dying. Node built-ins only, nothing that can
// fail to load: the safe router depends on this file and config.js alone.
export const FALLBACK = { model: 'claude-opus-5-5', effort: 'medium' }

export const isClaude = (model) => typeof model === 'string' && /^(claude-|opus|sonnet|haiku|fable)/i.test(model)

export const LEGACY_THINKING_PREFIX = 'clauderipple.v1:'

/** Old Eddy conversations may contain a signature that Anthropic did not issue. */
const anthropicThinking = (block) =>
  (block?.type !== 'thinking' && block?.type !== 'redacted_thinking') ||
  (block.type === 'redacted_thinking' ? true : typeof block.signature === 'string' && block.signature !== '' && !block.signature.startsWith(LEGACY_THINKING_PREFIX))

/**
 * A copy of an Anthropic Messages request that Anthropic will take on `target.model`: stateless
 * (no thread: Anthropic never saw this conversation), no foreign thinking blocks, the given effort.
 */
export function forAnthropic(body) {
  if (Array.isArray(body.messages)) {
    const foreign = body.messages.some((message) => message?.role === 'assistant' &&
      Array.isArray(message.content) && message.content.some((block) => !anthropicThinking(block)))
    if (!foreign) return body
    body = structuredClone(body)
    delete body.thread
    delete body.diagnostics
    for (const message of body.messages) {
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
      const kept = message.content.filter(anthropicThinking)
      message.content = kept.length ? kept : [{ type: 'text', text: '…' }]
    }
  }
  return body
}

export function toClaude(json, target = FALLBACK) {
  const body = forAnthropic(structuredClone(json))
  body.model = target.model
  body.output_config = { ...(body.output_config ?? {}), effort: target.effort }
  delete body.thread
  delete body.diagnostics
  return body
}

/** Whether a failed ChatGPT attempt is worth trying again before falling back (network, 5xx). */
export const transient = (status) => status === 502 || status === 503 || status === 504 || status === 500 || status === 529
