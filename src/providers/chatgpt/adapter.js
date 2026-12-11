import { randomUUID } from 'node:crypto'
import { ChatGptAccounts } from './accounts.js'
import { SseParser } from './sse.js'
import { MessageStream, estimateTokens, formatSse, responseUsage, toResponsesRequest, toolNameRestoreMap } from './translate.js'

const endpoint = 'https://chatgpt.com/backend-api/codex/responses'

function numericHeader(headers, name) {
  const raw = headers.get(name)
  if (raw === null || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : null
}

function quota(headers, at = Date.now()) {
  const window = (name) => {
    const stem = 'x-codex-' + name + '-'
    const used = numericHeader(headers, stem + 'used-percent')
    if (used === null || used > 100) return null
    const minutes = numericHeader(headers, stem + 'window-minutes')
    const reset = numericHeader(headers, stem + 'reset-after-seconds')
    return { used, minutes, resetsAt: reset === null ? null : at + reset * 1000 }
  }
  const primary = window('primary')
  const secondary = window('secondary')
  return primary || secondary ? { at, primary, secondary } : null
}

function failure(res, defer, status, type, note) {
  if (res.destroyed) return { status: 'aborted', note: 'client closed' }
  if (res.headersSent) res.end(formatSse('error', { error: { type, message: note } }))
  else if (defer) return { status, note, deferred: true }
  else res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type, message: note } }))
  return { status, note }
}

async function* events(body) {
  const parser = new SseParser()
  const decoder = new TextDecoder()
  const reader = body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      yield* parser.feed(decoder.decode(value, { stream: true }))
    }
  } finally {
    try { await reader.cancel() } catch {}
  }
}

export class ChatGptAdapter {
  constructor(cfg, log) {
    this.accounts = new ChatGptAccounts({ profile: cfg.profile, log })
    this.latest = null
    this.onQuota = null
  }

  status() {
    return this.accounts.read().map(account => ({
      id: account.id,
      restingSeconds: 0,
      needsReauth: account.expiresAt !== null && account.expiresAt < Date.now(),
      quota: this.latest?.account === account.id ? this.latest.quota : null,
    }))
  }

  async send(body, signal) {
    const [account] = await this.accounts.list()
    if (!account) return { status: 401 }
    const requestId = randomUUID()
    const once = (auth) => fetch(endpoint, {
      method: 'POST', signal, redirect: 'error',
      headers: {
        'content-type': 'application/json', accept: 'text/event-stream',
        'session-id': body.prompt_cache_key || requestId, 'x-client-request-id': requestId,
        ...ChatGptAccounts.headers(auth),
      },
      body: JSON.stringify(body),
    })
    let result = await once(account)
    if (result.status === 401 && await this.accounts.refreshAccount(account.id)) {
      const [fresh] = this.accounts.read()
      if (fresh?.id === account.id) {
        await result.body?.cancel().catch(() => {})
        result = await once(fresh)
      }
    }
    const snapshot = quota(result.headers)
    if (snapshot) {
      this.latest = { account: account.id, quota: snapshot }
      try { this.onQuota?.(snapshot) } catch {}
    }
    if (!result.ok) {
      await result.body?.cancel().catch(() => {})
      return { status: result.status }
    }
    return { status: result.status, body: result.body, account: account.id }
  }

  async handle(res, pathname, json, model, effort, { deferFailure = false, session } = {}) {
    const estimated = estimateTokens(json)
    if (pathname.endsWith('/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: estimated }))
      return { status: 200, note: 'estimated' }
    }
    const cancel = new AbortController()
    const disconnect = () => cancel.abort()
    res.once('close', disconnect)
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(20 * 60 * 1000)])
    const mapper = new MessageStream(model, estimated, toolNameRestoreMap(json))
    try {
      const request = toResponsesRequest(json, { model, effort, session })
      const sent = await this.send(request, signal)
      if (!sent.body) {
        const { status } = sent
        if (status === 401) return failure(res, deferFailure, 401, 'authentication_error', 'Run eddy login to connect ChatGPT')
        if (status === 429 || status === 402) return failure(res, deferFailure, 429, 'rate_limit_error', 'Codex usage limit reached')
        if (status === 403) return failure(res, deferFailure, 403, 'permission_error', 'Codex denied this request')
        if (status >= 500) return failure(res, deferFailure, 529, 'overloaded_error', 'Codex is temporarily unavailable')
        return failure(res, deferFailure, 400, 'invalid_request_error', 'Codex rejected the requested model or payload (HTTP ' + status + ')')
      }
      for await (const event of events(sent.body)) {
        const chunk = mapper.feed(event)
        if (chunk && json.stream === true) {
          if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
          res.write(chunk)
        }
        if (mapper.done) break
      }
      if (!mapper.done) throw new Error('Codex stream ended without a terminal response')
      if (json.stream === true) res.end()
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(mapper.answer))
      const usage = mapper.answer.usage
      return {
        status: 200, account: sent.account, stopReason: mapper.answer.stop_reason,
        usage: { input: usage.input_tokens, output: usage.output_tokens, cached: usage.cache_read_input_tokens, cacheWrite: 0 },
      }
    } catch (error) {
      return failure(res, deferFailure, 502, 'api_error', error.message)
    } finally { res.off('close', disconnect) }
  }

  async searchWeb(query, { model, effort, contextSize, maxResults }) {
    if (query.blockedDomains?.length) throw new Error('Search requires Anthropic domain exclusions')
    const result = await this.send({
      model, reasoning: { effort },
      instructions: 'Search the web for the query. Briefly summarize the results and cite the sources.',
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: query.query }] }],
      tools: [{ type: 'web_search', search_context_size: contextSize,
        ...(query.allowedDomains?.length ? { filters: { allowed_domains: query.allowedDomains } } : {}) }],
      tool_choice: 'required', stream: true, store: false,
    }, AbortSignal.timeout(30000))
    if (!result.body) throw new Error('Codex search returned HTTP ' + result.status)
    for await (const event of events(result.body)) {
      if (event.type !== 'response.completed') continue
      const cites = new Map()
      const excerpts = []
      for (const item of event.response.output ?? []) {
        for (const part of item.content ?? []) {
          if (part.type !== 'output_text') continue
          excerpts.push(part.text)
          for (const annotation of part.annotations ?? []) {
            if (annotation.type !== 'url_citation' || !/^https?:\/\//i.test(annotation.url ?? '')) continue
            cites.set(annotation.url, { url: annotation.url, title: annotation.title || annotation.url })
          }
        }
      }
      if (!cites.size) throw new Error('Codex search did not return citations')
      const usage = responseUsage(event.response.usage)
      return { hits: [...cites.values()].slice(0, maxResults), text: excerpts.join('\n'), account: result.account,
        usage: { input: usage.input_tokens, output: usage.output_tokens, cached: usage.cache_read_input_tokens, cacheWrite: 0 } }
    }
    throw new Error('Codex search ended before completion')
  }
}
