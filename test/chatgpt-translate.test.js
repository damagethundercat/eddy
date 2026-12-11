import assert from 'node:assert/strict'
import test from 'node:test'
import { MessageStream, toResponsesRequest, toolNameRestoreMap } from '../src/providers/chatgpt/translate.js'
import { SseParser } from '../src/providers/chatgpt/sse.js'

test('converts text, image, tool use and results without replaying foreign thinking', () => {
  const name = 'mcp__service__' + 'x'.repeat(65)
  const request = {
    system: [{ type: 'text', text: 'Follow project instructions' }],
    tools: [{ name, input_schema: { type: 'object' } }],
    tool_choice: { type: 'tool', name, disable_parallel_tool_use: true },
    messages: [
      { role: 'user', content: 'inspect' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'foreign' },
        { type: 'tool_use', id: 'tool1', name, input: { file: 'a' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', content: [
        { type: 'text', text: 'ok' }, { type: 'image', source: { type: 'url', url: 'https://example.test/image.png' } },
      ] }] },
    ],
  }
  const body = toResponsesRequest(request, { model: 'gpt-6.2-sol', effort: 'high', session: 'fixture' })
  assert.equal(body.model, 'gpt-6.2-sol')
  assert.equal(body.parallel_tool_calls, false)
  const alias = body.tools[0].name
  assert.equal(toolNameRestoreMap(request).get(alias), name)
  assert.equal(body.tool_choice.name, alias)
  assert.deepEqual(body.input.map(item => item.type), ['message', 'function_call', 'function_call_output'])
  assert.equal(body.input[1].call_id, body.input[2].call_id)
  assert.equal(body.input[2].output[1].type, 'input_image')
  assert.ok(!JSON.stringify(body).includes('foreign'))
})

test('streams text and a tool and accounts for separately reported cached tokens', () => {
  const stream = new MessageStream('gpt-6.2-sol', 20, new Map([['run', 'Run']]))
  const text = { type: 'message', content: [{ type: 'output_text', text: 'Hi' }] }
  const tool = { type: 'function_call', name: 'run', call_id: 'call_1', arguments: '{"a":1}' }
  const frames = [
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'H' },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'i' },
    { type: 'response.output_item.done', output_index: 0, item: text },
    { type: 'response.output_item.done', output_index: 1, item: tool },
    { type: 'response.completed', response: { output: [text, tool], usage: {
      input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 25 },
    } } },
  ].map(event => stream.feed(event)).join('')
  const decoded = new SseParser().feed(frames)
  assert.equal(decoded[0].type, 'message_start')
  assert.equal(decoded.at(-1).type, 'message_stop')
  assert.equal(decoded.filter(event => event.type === 'content_block_start').length, 2)
  assert.equal(stream.answer.usage.input_tokens, 75)
  assert.equal(stream.answer.usage.cache_read_input_tokens, 25)
  assert.equal(stream.answer.stop_reason, 'tool_use')
  assert.deepEqual(stream.answer.content, [{ type: 'text', text: 'Hi' },
    { type: 'tool_use', name: 'Run', id: 'call_1', input: { a: 1 } }])
})

test('parses SSE data across arbitrary chunk boundaries', () => {
  const parser = new SseParser()
  const source = ': comment\r\ndata: {\r\ndata: "type":"ok"}\r\n\r\ndata: [DONE]\n\n'
  const result = [...source].flatMap(ch => parser.feed(ch))
  assert.deepEqual(result, [{ type: 'ok' }])
  assert.equal(parser.sawDone, true)
})
