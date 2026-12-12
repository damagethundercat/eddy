import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../src/config.js'
import { effectiveChatGpt } from '../src/catalog.js'
import { continuesTranslatedTurn, decide, scanMarker, threadDecision } from '../src/routing.js'

const cfg = { ...defaults, chatgpt: effectiveChatGpt(defaults.chatgpt) }
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] })

test('claude models stay with Anthropic', () => {
  assert.deepEqual(decide({ model: 'claude-opus-5-5', messages: [user('hi')] }, cfg), { provider: 'anthropic' })
})

test('agent-file model with effort suffix routes to chatgpt', () => {
  assert.deepEqual(decide({ model: 'gpt-6.2-sol@high', messages: [user('task')] }, cfg), { provider: 'chatgpt', model: 'gpt-6.2-sol', effort: 'high' })
})

test('a resumed GPT-6.1 session and an older dashed marker route to GPT-6.2', () => {
  const body = { model: 'gpt-6.1-sol@high', messages: [user('[[eddy: gpt-6-1-sol@medium]]\nDo the thing')] }
  assert.deepEqual(decide(body, cfg), { provider: 'chatgpt', model: 'gpt-6.2-sol', effort: 'medium' })
  assert.deepEqual(decide({ model: body.model }, cfg), { provider: 'chatgpt', model: 'gpt-6.2-sol', effort: 'high' })
})

test('marker on a Claude request moves it to chatgpt', () => {
  const body = { model: 'claude-sonnet-5-5', messages: [user('<system-reminder>x</system-reminder>[[eddy: gpt-6-luna@low]] go')] }
  assert.deepEqual(decide(body, cfg), { provider: 'chatgpt', model: 'gpt-6-luna', effort: 'low' })
})

test('former Astra ids route to GPT-6.3 at their supported effort and ultra maps to max', () => {
  for (const id of ['gpt-6.2-astra', 'gpt-6-astra']) {
    assert.deepEqual(decide({ model: id + '@xhigh', messages: [user('x')] }, cfg), { provider: 'chatgpt', model: 'gpt-6.3-astra', effort: 'xhigh' })
  }
  assert.equal(decide({ model: 'gpt-6.1-sol@ultra', messages: [user('x')] }, cfg).effort, 'max')
})

test('tier words and unknown markers do not route', () => {
  assert.deepEqual(decide({ model: 'claude-opus-5-5', messages: [user('[[eddy: standard]] work')] }, cfg), { provider: 'anthropic' })
  assert.equal(scanMarker({ messages: [user('text first [[eddy: gpt-6-luna]]')] }), null)
})

test('unknown non-Claude model ids are refused by name', () => {
  assert.ok(decide({ model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017@high', messages: [user('x')] }, cfg).refuse)
})

test('thread handling', () => {
  assert.equal(threadDecision({ thread: { type: 'continue', previous_message_id: 'msg_x' } }), 'refuse')
  assert.equal(threadDecision({ thread: { type: 'create' } }), 'strip')
  assert.equal(threadDecision({}), 'none')
  assert.equal(continuesTranslatedTurn({ thread: { type: 'continue', previous_message_id: 'msg_0123456789abcdef01234567' } }), true)
  assert.equal(continuesTranslatedTurn({ thread: { type: 'continue', previous_message_id: 'msg_01AbCdEfG' } }), false)
})
