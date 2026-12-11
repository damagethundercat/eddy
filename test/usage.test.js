import assert from 'node:assert/strict'
import test from 'node:test'
import zlib from 'node:zlib'
import { UsageTap } from '../src/usage.js'

const sse = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":2,"cache_read_input_tokens":1000,"cache_creation_input_tokens":50,"output_tokens":1}}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"pong"}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}',
  '',
].join('\n')

test('reads usage from SSE split at awkward points', async () => {
  const tap = new UsageTap({ 'content-type': 'text/event-stream' })
  const bytes = Buffer.from(sse)
  for (let i = 0; i < bytes.length; i += 7) tap.write(bytes.subarray(i, i + 7))
  await tap.end()
  assert.deepEqual(tap.usage, { input: 2, cached: 1000, cacheWrite: 50, output: 42 })
  assert.equal(tap.stopReason, 'end_turn')
})

test('reads usage from gzip JSON', async () => {
  const body = JSON.stringify({ stop_reason: 'tool_use', usage: { input_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 0, output_tokens: 9 } })
  const tap = new UsageTap({ 'content-type': 'application/json', 'content-encoding': 'gzip' })
  tap.write(zlib.gzipSync(body))
  await tap.end()
  assert.deepEqual(tap.usage, { input: 5, cached: 7, cacheWrite: 0, output: 9 })
  assert.equal(tap.stopReason, 'tool_use')
})

test('stream error event is surfaced', async () => {
  const tap = new UsageTap({ 'content-type': 'text/event-stream' })
  tap.write(Buffer.from('data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'))
  await tap.end()
  assert.equal(tap.error, 'Overloaded')
})

test('unknown encoding disables the tap without throwing', async () => {
  const tap = new UsageTap({ 'content-type': 'application/json', 'content-encoding': 'weird' })
  tap.write(Buffer.from('garbage'))
  await tap.end()
  assert.equal(tap.usage.output, 0)
})
