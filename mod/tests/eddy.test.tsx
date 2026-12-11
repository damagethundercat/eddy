import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const NORMAL = { port: 8890, pid: 42, uptimeMs: 3_600_000, version: '0.1.0', mode: 'normal', chatgpt: [{ restingSeconds: 0, needsReauth: false }, { restingSeconds: 30, needsReauth: false }] }
type Router = { status?: Record<string, unknown> | null; proxy?: string; desktopPicker?: boolean; surfaces?: string[] }

/**
 * The engine beneath the mod: an Opus session whose Haiku judge answers `verdict`, settings that
 * send it through Eddy (`proxy`), and Eddy's /status answering `status` (null: HTTP 502).
 */
function world(on: On, verdict: string, store: Record<string, unknown> = {}, router: Router = {}) {
  const seen = { toasts: [] as string[], runs: [] as string[][] }
  on('ui.toast', (_, e) => { seen.toasts.push(String((e as { text?: unknown }).text ?? e)); return { value: undefined } as never })
  on('settings.read', () => ({ value: { env: { HTTPS_PROXY: router.proxy ?? 'http://127.0.0.1:8890' } } }) as never)
  on('fs.exists', () => ({ value: router.desktopPicker ?? false }))
  on('fs.read', () => ({ value: JSON.stringify({ picker: !!router.desktopPicker }) }))
  on('session.surfaces', () => ({ value: router.surfaces ?? ['desktop'] }))
  on('process.run', (_, e) => { seen.runs.push([...(e as { argv: string[] }).argv]); return { value: { exitCode: 0, stdout: '', stderr: '' } } as never })
  const status = router.status === undefined ? NORMAL : router.status
  on('http.fetch', () => ({ value: status ? { ok: true, status: 200, headers: {}, text: JSON.stringify(status) } : { ok: false, status: 502, headers: {}, text: '' } }) as never)
  mock.store(on, store)
  mock.clock(on, { now: 1_000_000 })
  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  const asked: string[] = []
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', () => ({ value: [] }))
  on('command.list', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'eddy' } }))
  on('model.complete', (_, e) => {
    asked.push(e.model)
    return { value: { isAnswered: true, text: verdict, usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  return Object.assign(asked, seen)
}

type Stepper = { turn: { step: (input: { turnId: string; index: number; model: string; effort: 'medium' | 'high' | 'xhigh' | 'max'; messageCount: number }) => AsyncIterable<unknown> } }

/** One main-loop step as the app sends it, read to its end. */
async function step($: Stepper, effort: 'high' | 'xhigh' | 'max' | 'medium'): Promise<void> {
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', effort, messageCount: 1 })) { /* no chunks beneath */ }
}

test('an xhigh verdict is sent as judged', async ($, on) => {
  const asked = world(on, '{"effort":"xhigh","sure":0.9,"why":"modules"}')
  let sentEffort: unknown
  on('turn.step', async function* (_, e) {
    sentEffort = e.effort
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  await $.prompt.submit({ text: 'refactor the router and the adapter together', origin: { kind: 'composer' } } as never)
  expect(asked).toEqual(['claude-haiku-5-5'])
  await step($, 'medium')
  expect(sentEffort).toBe('xhigh')
})

test('a max verdict is sent when the ceiling allows it', async ($, on) => {
  world(on, '{"effort":"max","sure":0.9,"why":"failed"}', { settings: { ceiling: 'max' } })
  let sentEffort: unknown
  on('turn.step', async function* (_, e) {
    sentEffort = e.effort
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  await $.prompt.submit({ text: '아직도 안 돼요', origin: { kind: 'composer' } } as never)
  await step($, 'medium')
  expect(sentEffort).toBe('max')
})

test('changing effort in the app turns Auto off', async ($, on) => {
  world(on, '{"effort":"high","sure":0.9,"why":"code"}')
  const sent: unknown[] = []
  on('turn.step', async function* (_, e) {
    sent.push(e.effort)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  await $.prompt.submit({ text: 'fix the failing test', origin: { kind: 'composer' } } as never)
  await step($, 'medium')
  await step($, 'max')
  expect(sent).toEqual(['high', 'max'])
  const ui = await $.ui.mount({ plugin: 'eddy', surface: 'desktop', component: 'SessionMode', props: { modes: [] } } as never)
  expect(await ui.find({ type: 'Button', key: 'auto' } as never)).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /max/ }))?.text).toBe('max')
  await ui.unmount()
})

for (const surface of ['desktop'] as const) {
  test(`the footer shows effort, cache time, Auto and settings (${surface})`, async ($, on) => {
    world(on, '{"effort":"high","sure":0.9,"why":"code"}')
    on('turn.step', async function* (_, e) {
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: 'claude-opus-5-5', input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as never
    })
    await $.prompt.submit({ text: 'fix the failing test', origin: { kind: 'composer' } } as never)
    await step($, 'medium')
    const ui = await $.ui.mount({ plugin: 'eddy', surface, component: 'SessionMode', props: { modes: [] } } as never)
    expect((await ui.find({ type: 'Text', text: /high/ }))?.text).toBe('high · 60m')
    expect(await ui.find({ type: 'Text', text: /⧗|◑/ })).toBeFalsy()
    expect(await ui.find({ type: 'Button', key: 'settings' } as never)).toBeTruthy()
    await ui.unmount()
  })
}

test('/eddy opens the settings panel; a press saves the setting', async ($, on) => {
  world(on, '{"effort":"high"}')
  await $.command.run({ command: 'eddy', args: '' } as never)
  for (const surface of ['desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'eddy', surface, component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, bodyColumns: 100, maxRows: 20 } } as never)
    expect(await ui.find({ type: 'Text', text: /down ·/ })).toBeFalsy()
    expect(await ui.find({ type: 'Button', key: 'refresh' } as never)).toBeFalsy()
    expect(await ui.find({ type: 'Button', key: 'close' } as never)).toMatchObject({ text: '×' })
    // The chosen option is bold Text, the others Buttons.
    expect(await ui.find({ type: 'Button', key: 'Highest:xhigh' } as never)).toBeFalsy()
    expect(await ui.find({ type: 'Button', key: 'Highest:max' } as never)).toBeTruthy()
    await ui.press({ key: 'Highest:max' } as never)
    expect(((await $.command.run({ command: 'eddy', args: 'status' } as never)) as { text: string }).text).toMatch(/up to max/)
    expect(await ui.find({ type: 'Button', key: 'Highest:max' } as never)).toBeFalsy()
    expect(await ui.find({ type: 'Button', key: 'Highest:xhigh' } as never)).toBeTruthy()
    await ui.press({ key: 'Highest:xhigh' } as never)
    await ui.unmount()
  }
})

test('the panel corner shows 5-hour and weekly percents per provider, nothing else', async ($, on) => {
  world(on, '{}', {}, { proxy: '', desktopPicker: true, status: {
    ...NORMAL,
    quota: {
      claude: { at: 1, five: { used: 6, resetsAt: null }, week: { used: 34, resetsAt: null } },
      // A window whose reset has passed shows 0.
      codex: { at: 1, five: { used: 62, resetsAt: 10 }, week: { used: 14, resetsAt: null } },
    },
  } })
  const reply = await $.command.run({ command: 'eddy', args: 'usage' } as never) as { text: string }
  expect(reply.text).toBe('Claude 5시간 6% · 주간 34%\nCodex 5시간 0% · 주간 14%')
  await $.command.run({ command: 'eddy', args: '' } as never)
  for (const surface of ['desktop'] as const) {
    const panel = await $.ui.mount({ plugin: 'eddy', surface, component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 100, maxRows: 20 } } as never)
    expect(await panel.find({ type: 'Text', text: '34%' })).toBeTruthy()
    expect(await panel.find({ type: 'Text', text: '14%' })).toBeTruthy()
    expect(await panel.find({ type: 'Text', text: /사용량|한도|라우터 시작/ })).toBeFalsy()
    expect(await panel.find({ type: 'Svg' } as never)).toBeTruthy()
    await panel.unmount()
  }
})

test('no known limits: the corner stays empty', async ($, on) => {
  world(on, '{}', {}, { proxy: '', desktopPicker: true, status: { ...NORMAL } })
  expect(((await $.command.run({ command: 'eddy', args: 'usage' } as never)) as { text: string }).text).toBe('사용량 정보 없음')
  await $.command.run({ command: 'eddy', args: '' } as never)
  const panel = await $.ui.mount({ plugin: 'eddy', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 100, maxRows: 20 } } as never)
  expect(await panel.find({ type: 'Svg' } as never)).toBeFalsy()
  await panel.unmount()
})

test('a router that does not answer is named in the panel, the footer and started again', async ($, on) => {
  const seen = world(on, '{"effort":"high"}', {}, { status: null })
  await $.command.run({ command: 'eddy', args: '' } as never)
  const ui = await $.ui.mount({ plugin: 'eddy', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, bodyColumns: 100, maxRows: 20 } } as never)
  expect((await ui.find({ type: 'Text', text: /down ·/ }))?.text).toMatch(/HTTP 502/)
  await ui.unmount()
  const footer = await $.ui.mount({ plugin: 'eddy', surface: 'desktop', component: 'SessionMode', props: { modes: [] } } as never)
  expect(await footer.find({ type: 'Text', text: 'eddy off' })).toBeTruthy()
  await footer.unmount()
  expect(seen.runs.length).toBe(1)
  expect(seen.runs[0]!.slice(-2)).toEqual(['start', '--recover'])
  expect(seen.runs[0]![1]!.endsWith('/bin/eddy.js')).toBe(true)
  expect(seen.toasts.join(' ')).toMatch(/응답 없음/)
})

test('a terminal or headless session (an agent runner) is left alone: no judge, no effort change, no footer', async ($, on) => {
  const asked = world(on, '{"effort":"max","sure":0.9,"why":"x"}', {}, { surfaces: [] })
  let sentEffort: unknown
  on('turn.step', async function* (_, e) {
    sentEffort = e.effort
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  await $.prompt.submit({ text: 'design the whole plugin system', origin: { kind: 'sdk' } } as never)
  await step($, 'medium')
  expect(asked).toEqual([])
  expect(sentEffort).toBe('medium')
  const footer = await $.ui.mount({ plugin: 'eddy', surface: 'terminal', component: 'SessionMode', props: { modes: [] } } as never)
  expect(await footer.find({ type: 'Button', key: 'auto' } as never)).toBeFalsy()
  await footer.unmount()
})

const footerText = async ($: { ui: { mount: (i: never) => Promise<{ find: (q: never) => Promise<{ text?: string } | undefined>; unmount: () => Promise<void> }> } }) => {
  const ui = await $.ui.mount({ plugin: 'eddy', surface: 'desktop', component: 'SessionMode', props: { modes: [] } } as never)
  const text = (await ui.find({ type: 'Text', text: /direct|eddy off|high|—/ } as never))?.text
  await ui.unmount()
  return text
}

test('the safe router shows "direct" and says why', async ($, on) => {
  const seen = world(on, '{"effort":"high","sure":0.9}', {}, { status: { pid: 7, port: 8890, uptimeMs: 60_000, mode: 'safe', reason: 'router crashed 3x' } })
  await $.prompt.submit({ text: 'fix the failing test', origin: { kind: 'composer' } } as never)
  expect(await footerText($ as never)).toBe('direct')
  expect(seen.toasts.join(' ')).toMatch(/안전 모드.*router crashed 3x/)
  expect(((await $.command.run({ command: 'eddy', args: 'status' } as never)) as { text: string }).text).toMatch(/router safe/)
})

test('eddy direct (no proxy in settings) shows "direct"', async ($, on) => {
  world(on, '{"effort":"high","sure":0.9}', {}, { proxy: '' })
  await $.prompt.submit({ text: 'fix the failing test', origin: { kind: 'composer' } } as never)
  expect(await footerText($ as never)).toBe('direct')
})

test('a GPT call just sent to Claude shows "direct" and a toast', async ($, on) => {
  const seen = world(on, '{"effort":"high","sure":0.9}', {}, { status: { ...NORMAL, lastFallback: { at: 1_000_000 - 60_000, from: 'gpt-6.1-sol', to: 'claude-opus-5-5', effort: 'medium', reason: 'all accounts resting' } } })
  await $.prompt.submit({ text: 'fix the failing test', origin: { kind: 'composer' } } as never)
  expect(await footerText($ as never)).toBe('direct')
  expect(seen.toasts.join(' ')).toMatch(/gpt-6.1-sol 실패 → opus-5-5 medium/)
  expect(((await $.command.run({ command: 'eddy', args: 'status' } as never)) as { text: string }).text).toMatch(/last fallback .*all accounts resting/)
})
