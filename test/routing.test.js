import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../src/config.js'
import { continuesTranslatedTurn, decide, scanMarker, threadDecision } from '../src/routing.js'

const cfg = defaults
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

test('astra effort is clamped to high, ultra to max', () => {
  assert.equal(decide({ model: 'gpt-6.2-astra@xhigh', messages: [user('x')] }, cfg).effort, 'high')
  // The former Astra id (resumed sessions, agent files) lands on its successor with the same cap.
  assert.deepEqual(decide({ model: 'gpt-6-astra@xhigh', messages: [user('x')] }, cfg), { provider: 'chatgpt', model: 'gpt-6.2-astra', effort: 'high' })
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
