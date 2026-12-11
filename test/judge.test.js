import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cacheLeft, finalEffort, isClaudeModel, normalize, parseVerdict, shouldJudge } from '../mod/hooks/judge.ts'

const s = normalize({})

test('defaults: auto, up to xhigh; old step-down and floor settings are dropped', () => {
  assert.deepEqual(s, { auto: true, ceiling: 'xhigh' })
  assert.deepEqual(normalize({ lower: true, floor: 'high', ceiling: 'low' }), { auto: true, ceiling: 'high' })
})

test('the verdict stands up to the ceiling', () => {
  assert.equal(finalEffort({ effort: 'max', why: '' }, s).effort, 'xhigh')
  assert.equal(finalEffort({ effort: 'xhigh', why: 'x' }, s).effort, 'xhigh')
  assert.equal(finalEffort({ effort: 'low', why: '' }, s).effort, 'low')
  assert.equal(finalEffort({ effort: 'max', why: '' }, { ...s, ceiling: 'max' }).effort, 'max')
})

test('verdict parsing tolerates prose and broken JSON', () => {
  assert.deepEqual(parseVerdict('ok {"effort":"high","sure":0.8,"why":"code"} done'), { effort: 'high', sure: 0.8, why: 'code' })
  assert.deepEqual(parseVerdict('{"effort":"max","why":"x",}'), { effort: 'max', why: '' })
  assert.equal(parseVerdict('no idea'), undefined)
})

test('only human prompts on Claude models are judged; short follow-ups keep the effort', () => {
  const base = { text: 'implement the panel', human: true, auto: true, model: 'claude-opus-5-5', hostCommand: false, hasAttachments: false, current: null, assistantTail: '' }
  assert.equal(shouldJudge(base), true)
  assert.equal(shouldJudge({ ...base, model: 'gpt-6.1-sol@high' }), false)
  assert.equal(shouldJudge({ ...base, auto: false }), false)
  assert.equal(shouldJudge({ ...base, text: 'ㅇㅋ', current: { by: 'auto' } }), false)
  assert.equal(shouldJudge({ ...base, text: 'ㅇㅋ', current: { by: 'auto' }, assistantTail: '진행할까요?' }), true)
  assert.equal(shouldJudge({ ...base, text: '다시', current: { by: 'auto' } }), true)
  assert.equal(isClaudeModel('claude-sonnet-5-5'), true)
  assert.equal(isClaudeModel('opus'), true)
})

test('cache time left', () => {
  assert.equal(cacheLeft(1000 + 42 * 60000 + 5, 1000), '42m')
  assert.equal(cacheLeft(1000 + 30000, 1000), '<1m')
  assert.equal(cacheLeft(500, 1000), 'cold')
})
