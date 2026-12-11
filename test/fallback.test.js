import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FALLBACK, forAnthropic, LEGACY_THINKING_PREFIX, isClaude, toClaude, transient } from '../src/fallback.js'

test('toClaude: Opus medium, stateless, only Anthropic-signed thinking kept', () => {
  const json = {
    model: 'gpt-6.1-sol', thread: { type: 'continue' }, diagnostics: {}, output_config: { effort: 'xhigh', format: 'x' },
    messages: [
      { role: 'user', content: '[[eddy: gpt-6-1-sol@high]] hi' },
      { role: 'assistant', content: [
        { type: 'thinking', thinking: 'ours', signature: `${LEGACY_THINKING_PREFIX}abc` },
        { type: 'thinking', thinking: 'unsigned', signature: '' },
        { type: 'thinking', thinking: 'anthropic', signature: 'EqQBCkYIBxgC' },
        { type: 'tool_use', id: 'call_1', name: 'Bash', input: {} },
      ] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: `${LEGACY_THINKING_PREFIX}x` }] },
    ],
  }
  const out = toClaude(json)
  assert.equal(out.model, FALLBACK.model)
  assert.deepEqual(out.output_config, { effort: 'medium', format: 'x' })
  assert.equal(out.thread, undefined)
  assert.equal(out.diagnostics, undefined)
  assert.deepEqual(out.messages[1].content.map((b) => b.thinking ?? b.type), ['anthropic', 'tool_use'])
  assert.deepEqual(out.messages[2].content, [{ type: 'text', text: '…' }])
  assert.equal(json.model, 'gpt-6.1-sol', 'the original is untouched')
})

test('isClaude and transient', () => {
  assert.ok(isClaude('claude-opus-5-5') && isClaude('opus') && !isClaude('gpt-6.1-sol') && !isClaude(undefined))
  assert.ok(transient(502) && transient(529) && !transient(429) && !transient(400) && !transient(401))
})


test('on a normal Claude turn the model and signed thinking survive legacy GPT sanitization', () => {
  const initial = { model: 'claude-sonnet-5-5', messages: [{ role: 'assistant', content: [
    { type: 'thinking', signature: 'native' },
    { type: 'text', text: 'reply' },
  ] }] }
  assert.equal(forAnthropic(initial), initial)
  initial.messages[0].content.unshift({ type: 'thinking', signature: LEGACY_THINKING_PREFIX + 'legacy' })
  const result = forAnthropic(initial)
  assert.equal(result.model, initial.model)
  assert.deepEqual(result.messages[0].content, initial.messages[0].content.slice(1))
})
