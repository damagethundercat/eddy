// Eddy's Claude Code mod: Auto effort, the footer line under the prompt, a plain settings panel.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, RenderInput } from 'claude-code'

import type { Effort, Fallback, Pick, QuotaWindow, Quotas, RouteMode } from '../types'
import { EFFORTS, JUDGE_SYSTEM, cacheLeft, finalEffort, isClaudeModel, judgeContext, normalize, parseVerdict, shouldJudge } from './judge'
import type { Settings, Verdict } from './judge'

const pick = atom({ plugin: 'eddy', key: 'pick' } as const, null)
const deciding = atom({ plugin: 'eddy', key: 'deciding' } as const, false)
const cacheUntil = atom({ plugin: 'eddy', key: 'cacheUntil' } as const, null)
const panel = atom({ plugin: 'eddy', key: 'panel' } as const, false)
const lastRun = atom({ plugin: 'eddy', key: 'lastRun' } as const, null)
const router = atom({ plugin: 'eddy', key: 'router' } as const, null)
const appEffort = atom({ plugin: 'eddy', key: 'appEffort' } as const, null)
const modelIs = atom({ plugin: 'eddy', key: 'model' } as const, null)
// Bumped on every save: the footer and panel read it, so a saved setting redraws them.
const rev = atom({ plugin: 'eddy', key: 'rev' } as const, 0)

const HAIKU = 'claude-haiku-5-5'
const CACHE_TTL_MS = 60 * 60 * 1000

let ticking = false
let sequence = 0
// Module memory (starts over on reload): the last start attempt, and what was already told.
let lastRevive = 0
let toldMode: RouteMode | null = null
let toldFallbackAt = 0
// A fallback this recent still shows "direct" in the footer.
const FALLBACK_SHOWN_MS = 10 * 60 * 1000
const REVIVE_EVERY_MS = 60 * 1000

async function home($: EngineInterface): Promise<string> {
  const user = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '~'
  return (await $.env.get('EDDY_HOME')) ?? `${user.replace(/\\/g, '/')}/.eddy`
}
async function optional($: EngineInterface, path: string): Promise<string | null> {
  try { return await $.fs.exists(path) ? String(await $.fs.read(path)) : null } catch { return null }
}
async function settings($: EngineInterface): Promise<Settings> {
  await read($, rev)
  return normalize(await $.store.get('settings'))
}
async function save($: EngineInterface, s: Settings): Promise<void> {
  await $.store.set('settings', s)
  await update($, rev, n => n + 1)
}
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
async function report($: EngineInterface, where: string, error: unknown): Promise<void> {
  try { $.ui.toast(`eddy · ${where}: ${reason(error)}`) } catch { /* nothing left to say it with */ }
}

type Status = {
  port: number; pid: number; uptimeMs: number; mode?: 'normal' | 'safe'; reason?: string
  lastFallback?: Fallback | null
  quota?: Quotas
  chatgpt?: { restingSeconds: number; needsReauth: boolean }[]
}

// Provider marks for the panel's usage corner. The desktop draws an Svg as an isolated image,
// so the fill is a fixed neutral grey rather than currentColor.
const MARK = '#8a8a8a'
const PROVIDERS = [
  { key: 'claude', name: 'Claude', svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${MARK}"><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"/></svg>` },
  { key: 'codex', name: 'Codex', svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${MARK}" fill-rule="evenodd"><path d="M21.55 10.004a5.416 5.416 0 00-.478-4.501c-1.217-2.09-3.662-3.166-6.05-2.66A5.59 5.59 0 0010.831 1C8.39.995 6.224 2.546 5.473 4.838A5.553 5.553 0 001.76 7.496a5.487 5.487 0 00.691 6.5 5.416 5.416 0 00.477 4.502c1.217 2.09 3.662 3.165 6.05 2.66A5.586 5.586 0 0013.168 23c2.443.006 4.61-1.546 5.361-3.84a5.553 5.553 0 003.715-2.66 5.488 5.488 0 00-.693-6.497v.001zm-8.381 11.558a4.199 4.199 0 01-2.675-.954c.034-.018.093-.05.132-.074l4.44-2.53a.71.71 0 00.364-.623v-6.176l1.877 1.069c.02.01.033.029.036.05v5.115c-.003 2.274-1.87 4.118-4.174 4.123zM4.192 17.78a4.059 4.059 0 01-.498-2.763c.032.02.09.055.131.078l4.44 2.53c.225.13.504.13.73 0l5.42-3.088v2.138a.068.068 0 01-.027.057L9.9 19.288c-1.999 1.136-4.552.46-5.707-1.51h-.001zM3.023 8.216A4.15 4.15 0 015.198 6.41l-.002.151v5.06a.711.711 0 00.364.624l5.42 3.087-1.876 1.07a.067.067 0 01-.063.005l-4.489-2.559c-1.995-1.14-2.679-3.658-1.53-5.63h.001zm15.417 3.54l-5.42-3.088L14.896 7.6a.067.067 0 01.063-.006l4.489 2.557c1.998 1.14 2.683 3.662 1.529 5.633a4.163 4.163 0 01-2.174 1.807V12.38a.71.71 0 00-.363-.623zm1.867-2.773a6.04 6.04 0 00-.132-.078l-4.44-2.53a.731.731 0 00-.729 0l-5.42 3.088V7.325a.068.068 0 01.027-.057L14.1 4.713c2-1.137 4.555-.46 5.707 1.513.487.833.664 1.809.499 2.757h.001zm-11.741 3.81l-1.877-1.068a.065.065 0 01-.036-.051V6.559c.001-2.277 1.873-4.122 4.181-4.12.976 0 1.92.338 2.671.954-.034.018-.092.05-.131.073l-4.44 2.53a.71.71 0 00-.365.623l-.003 6.173v.002zm1.02-2.168L12 9.25l2.414 1.375v2.75L12 14.75l-2.415-1.375v-2.75z"/></svg>` },
] as const

/** A window's used percent; one whose reset time has passed has started over at 0. */
function used(w: QuotaWindow, now: number): string {
  if (!w) return '–'
  return `${w.resetsAt !== null && w.resetsAt <= now ? 0 : Math.round(w.used)}%`
}

/** Providers with known limits: name, 5-hour percent, weekly percent. */
function quotaRows(q: Quotas | undefined, now: number) {
  return PROVIDERS.flatMap(p => {
    const v = q?.[p.key]
    return v ? [{ ...p, five: used(v.five, now), week: used(v.week, now) }] : []
  })
}

/**
 * Eddy acts only in a session the Claude app draws (desktop, also mobile or an editor): a terminal or
 * headless Claude Code (an agent runner, a script) shares the settings that load this mod and is left alone.
 */
async function inApp($: EngineInterface): Promise<boolean> {
  return (await $.session.surfaces()).some(s => s !== 'terminal')
}

/** Desktop can get its egress proxy from the host's active profile. */
async function proxied($: EngineInterface, dir: string, config: { port?: number; picker?: boolean }): Promise<boolean> {
  const port = config.port ?? 8890
  try {
    const env = await $.settings.read({ key: 'env' }) as Record<string, string> | undefined
    const proxy = env?.HTTPS_PROXY || await $.env.get('HTTPS_PROXY')
    if (proxy === `http://127.0.0.1:${port}` || proxy === `http://localhost:${port}`) return true
  } catch { /* Desktop may supply the network configuration separately. */ }
  return (await $.session.surfaces()).includes('desktop') &&
    (config.picker === true || await $.fs.exists(`${dir}/connection-desktop.json`))
}

/** Starts Eddy's supervisor (`eddy start`), at most once a minute. */
async function revive($: EngineInterface, now: number): Promise<void> {
  if (now - lastRevive < REVIVE_EVERY_MS) return
  lastRevive = now
  try {
    // EDDY_NODE is the Node that ran `eddy connect cli`; the app's PATH may have none or an older one.
    const node = (await $.env.get('EDDY_NODE')) || 'node'
    await $.process.run([node, `${$.plugin.root.replace(/\\/g, '/')}/../bin/eddy.js`, 'start', '--recover'], { timeoutMs: 20000 })
  } catch (error) { await report($, 'eddy start', error) }
}

/** Tells the person once per change: a new mode, or a new ChatGPT call sent to Claude. */
function tell($: EngineInterface, mode: RouteMode, why: string | undefined, fallback: Fallback | null | undefined, now: number): void {
  if (mode !== toldMode) {
    // A session that never went through Eddy (a terminal without `eddy connect cli`) is not told so.
    if (toldMode !== null ? true : mode !== 'normal' && mode !== 'direct') {
      const text = mode === 'safe' ? `Eddy 안전 모드: GPT 대신 Opus 5.5 medium으로 갑니다 — ${why ?? ''} · 복구를 요청하세요`
        : mode === 'direct' ? 'Claude에 바로 연결됩니다'
        : mode === 'down' ? 'Eddy 응답 없음 — 다시 켜는 중'
        : 'Eddy 정상으로 돌아왔습니다'
      $.ui.toast(text)
    }
    toldMode = mode
  }
  if (fallback && fallback.at > toldFallbackAt) {
    if (toldFallbackAt !== 0 || now - fallback.at < FALLBACK_SHOWN_MS) {
      $.ui.toast(`${fallback.from} 실패 → ${fallback.to.replace('claude-', '')} ${fallback.effort}로 보냄 — ${fallback.reason}`)
    }
    toldFallbackAt = fallback.at
  }
}

/** The router's admin /status: the route mode for the footer, and port, pid, uptime, accounts for the panel. */
async function refreshRouter($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  try {
    const dir = await home($)
    const raw = await optional($, `${dir}/config.json`)
    const config: { adminPort?: number; port?: number; picker?: boolean } = raw ? JSON.parse(raw) : {}
    if (!(await proxied($, dir, config))) {
      await update($, router, () => ({ ok: true, mode: 'direct' as const, text: 'Eddy 연결 해제 상태', at: now }))
      return tell($, 'direct', undefined, null, now)
    }
    const admin = config.adminPort ?? 8891
    const response = await Promise.race([$.http.fetch(`http://127.0.0.1:${admin}/status`), $.clock.sleep(1500).then(() => null)])
    if (!response) throw new Error('1.5초 초과')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const s = JSON.parse(response.text) as Status
    const minutes = Math.round(s.uptimeMs / 60000)
    const uptime = minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`
    if (s.mode === 'safe') {
      await update($, router, () => ({ ok: true, mode: 'safe' as const, reason: s.reason, text: `safe · pid ${s.pid} · ${uptime} · ${s.reason ?? ''}`, at: now }))
      return tell($, 'safe', s.reason, null, now)
    }
    const list = Array.isArray(s.chatgpt) ? s.chatgpt : []
    const accounts = `${list.filter(a => !a.needsReauth && !a.restingSeconds).length}/${list.length}`
    const fallback = s.lastFallback ?? null
    await update($, router, () => ({ ok: true, mode: 'normal' as const, fallback, text: `${s.port} · pid ${s.pid} · ${uptime} · chatgpt ${accounts}`, at: now, quota: s.quota }))
    tell($, 'normal', undefined, fallback, now)
  } catch (error) {
    await update($, router, () => ({ ok: false, mode: 'down' as const, text: `응답 없음 (${reason(error)}) — 다시 켜는 중`, at: now }))
    tell($, 'down', undefined, null, now)
    await revive($, now)
  }
}

function startTicking($: EngineInterface): void {
  if (ticking) return
  ticking = true
  // The footer's cache minutes move once a minute, and the router is checked on the same beat:
  // the footer shows "direct" when Eddy is not routing, and a dead Eddy is started again.
  $.clock.every(60_000, async () => {
    await refreshRouter($)
    $.ui.invalidate('ui.render')
  })
}

async function askHaiku($: EngineInterface, context: string): Promise<Verdict> {
  const answer = await $.model.complete({ model: HAIKU, system: JUDGE_SYSTEM, prompt: context, maxTokens: 160, timeoutMs: 6000, effort: 'low' })
  if (!answer.isAnswered) throw new Error(`haiku: ${answer.reason}`)
  const verdict = parseVerdict(answer.text)
  if (!verdict) throw new Error('haiku: no verdict')
  return verdict
}

async function judge($: EngineInterface, context: string): Promise<{ verdict?: Verdict; by: 'haiku'; ms: number; error?: string }> {
  const started = await $.clock.now()
  try { return { verdict: await askHaiku($, context), by: 'haiku', ms: await $.clock.now() - started } }
  catch (error) { return { by: 'haiku', ms: await $.clock.now() - started, error: reason(error) } }
}

async function toggleAuto($: EngineInterface): Promise<boolean> {
  const s = await settings($)
  await save($, { ...s, auto: !s.auto })
  return !s.auto
}
async function togglePanel($: EngineInterface): Promise<void> {
  const open = !(await read($, panel))
  await update($, panel, () => open)
  if (open) await refreshRouter($)
}

/** An effort the app sends that differs from what it sent last, on the same model, is the person's own pick. */
async function prepareStep($: EngineInterface, e: { model: string; effort?: Effort | number }): Promise<Effort | undefined> {
  const sent = typeof e.effort === 'string' ? e.effort : null
  const previousModel = await read($, modelIs)
  const previous = await read($, appEffort)
  if (previousModel !== e.model) await update($, modelIs, () => e.model)
  if (sent !== previous) await update($, appEffort, () => sent)
  const s = await settings($)
  if (previousModel === e.model && previous !== null && sent !== null && sent !== previous && s.auto) {
    await save($, { ...s, auto: false })
    await update($, pick, () => ({ effort: sent, by: 'manual' as const, why: '앱에서 변경', at: Date.now() }))
    $.ui.toast(`Auto 꺼짐 — 앱에서 고른 ${sent}로 갑니다`)
    return undefined
  }
  const p = await read($, pick)
  if (!s.auto || !p || sent === null || !isClaudeModel(e.model)) return undefined
  return p.effort
}

const LABEL_WIDTH = 10

/**
 * One setting as a segmented row. Every option is the same plain Button, the chosen one bold and
 * the rest dim, so picking one never changes an element's kind or width and nothing shifts.
 */
function Row(el: ReturnType<EngineInterface['ui']['resolve']>, label: string, options: readonly string[], current: string, onPick: (value: string) => void, note?: string) {
  const { Box, Text, Button } = el
  return (
    <Box key={label} flexDirection="row" columnGap={2} alignItems="center">
      <Box width={LABEL_WIDTH} flexShrink={0}><Text dimColor>{label}</Text></Box>
      <Box flexDirection="row" columnGap={2} flexShrink={0}>
        {options.map(option => {
          const chosen = option === current
          return (
            // The desktop's native button ignores text styles (only dim shows), so the chosen option is a
            // bold Text instead, padded like a plain button so the row stays put; pressing it would do nothing anyway.
            chosen
              ? <Box key={`${label}:${option}`} paddingX="sm"><Text bold>{option}</Text></Box>
              : <Button key={`${label}:${option}`} plain dimColor label={option} onPress={() => onPick(option)} />

          )
        })}
      </Box>
      {note ? <Text dimColor wrap="truncate">{note}</Text> : null}
    </Box>
  )
}

async function renderPanel($: EngineInterface, e: RenderInput): Promise<RenderElement> {
  const el = $.ui.resolve(e)
  const { Box, Text, Button } = el
  const s = await settings($)
  const set = async (change: Partial<Settings>) => { await save($, normalize({ ...s, ...change })) }
  const r = await read($, router)
  const now = await $.clock.now()
  // Terminal has no Svg: the provider's name stands in for its mark.
  const Svg = e.surface === 'terminal' ? undefined : (el as { Svg?: (props: { source: string; alt: string; width?: number; height?: number }) => RenderElement }).Svg
  return (
    // paddingLeft lines the labels up with the composer's + below the panel.
    <Box flexDirection="column" rowGap={0.5} width="100%" paddingLeft="lg">
      <Box flexDirection="row" columnGap={1} alignItems="center">
        <Text bold>eddy</Text>
        {/* Router up: a small filled dot; down or not yet checked: an empty one (the full line is /eddy status). */}
        <Text size="caption">{r?.ok ? '●' : '○'}</Text>
        {r && r.mode !== 'normal' ? <Text color="error" size="caption" wrap="truncate">{`${r.mode} · ${r.text}`}</Text> : null}
        <Box flexGrow={1} />
        {quotaRows(r?.quota, now).map(q => (
          <Box key={`quota:${q.key}`} flexDirection="row" columnGap={0.5} alignItems="center" flexShrink={0}>
            {Svg ? <Svg source={q.svg} alt={q.name} width={14} height={14} /> : <Text dimColor>{q.name}</Text>}
            <Text dimColor>{q.five}</Text>
            <Text dimColor>{q.week}</Text>
          </Box>
        ))}
        <Button key="close" plain dimColor role="dismiss" label="×" onPress={() => { void update($, panel, () => false) }} />
      </Box>
      {Row(el, 'Auto', ['on', 'off'], s.auto ? 'on' : 'off', v => { void set({ auto: v === 'on' }) })}
      {Row(el, 'Highest', EFFORTS.slice(2), s.ceiling, v => { void set({ ceiling: v as Effort }) })}
    </Box>
  ) as RenderElement
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    try {
      await $.command.register({ name: 'eddy', description: 'Eddy: 설정 열기 · /eddy auto · /eddy usage · /eddy status', argumentHint: '[auto|usage|status]', immediate: true })
      const stored = await $.store.get('pick') as Pick | undefined
      if (stored && !(await read($, pick))) await update($, pick, () => stored)
      if (await inApp($)) startTicking($)
    } catch (error) { await report($, 'session.start', error) }
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    if (!(await inApp($))) return next(e)
    const mine = ++sequence
    try { await refreshRouter($) } catch (error) { await report($, 'router', error) }
    try {
      const s = await settings($)
      const model = await $.session.model()
      const text = e.text ?? ''
      let hostCommand = false
      if (text.trim().startsWith('/')) {
        const name = text.trim().split(/\s+/)[0]!.slice(1)
        const command = (await $.command.list()).find(c => c.name === name)
        hostCommand = !command || command.source === 'builtin' || name === 'eddy'
      }
      const human = ['composer', 'bridge', 'sdk'].includes(e.origin.kind) && !e.isMeta
      const messages = await $.session.messages()
      const lastAssistant = messages.findLast(m => m.role === 'assistant')?.text ?? ''
      const lastUser = messages.findLast(m => m.role === 'user' && m.text.trim())?.text
      const current = await read($, pick)
      // Steering a running turn keeps its effort.
      if (!e.turnId && shouldJudge({ text, human, auto: s.auto, model, hostCommand, hasAttachments: !!e.attachments?.length, current, assistantTail: lastAssistant })) {
        await update($, deciding, () => true)
        const judged = await judge($, judgeContext({ model, effort: current?.effort ?? null, lastUser, lastAssistant, next: text }))
        const now = await $.clock.now()
        if (judged.verdict && mine === sequence && (await settings($)).auto) {
          const final = finalEffort(judged.verdict, s)
          const value: Pick = { effort: final.effort, by: 'auto', why: final.why, at: now, judgedBy: judged.by, ms: judged.ms }
          await update($, pick, () => value)
          await $.store.set('pick', value)
        }
        await update($, lastRun, () => ({ at: now, by: judged.by, ms: judged.ms, ...(judged.verdict ? { judged: judged.verdict.effort, effort: finalEffort(judged.verdict, s).effort } : {}), ...(judged.error ? { error: judged.error } : {}) }))
        if (!judged.verdict) $.ui.toast(`eddy 판정 실패: ${judged.error ?? '?'} — 지난 수준 유지`)
      }
    } catch (error) { await report($, 'prompt.submit', error) }
    finally { if (mine === sequence && await read($, deciding)) await update($, deciding, () => false) }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    let request = e
    try {
      if (!e.agentId && await inApp($)) {
        const effort = await prepareStep($, e)
        if (effort && effort !== e.effort) request = { ...e, effort }
      }
    } catch (error) { await report($, 'turn.step', error) }
    const answer = yield* next(request)
    try {
      if (!e.agentId && answer.usage && isClaudeModel(e.model)) {
        const until = (await $.clock.now()) + CACHE_TTL_MS
        await update($, cacheUntil, () => until)
      }
    } catch (error) { await report($, 'turn.step cache', error) }
    return answer
  })

  on('classic.SessionStart', async ($, e, next) => {
    try {
      if (e.source === 'clear') await update($, cacheUntil, () => null)
    } catch (error) { await report($, 'SessionStart', error) }
    return next(e)
  })

  on('command.run', { command: 'eddy' }, async ($, e) => {
    const [sub = ''] = e.args.trim().toLowerCase().split(/\s+/)
    if (sub === 'auto') return { text: `Auto ${await toggleAuto($) ? '켬' : '끔'}` }
    if (sub === 'usage') {
      await refreshRouter($)
      const rows = quotaRows((await read($, router))?.quota, await $.clock.now())
      return { text: rows.length ? rows.map(q => `${q.name} 5시간 ${q.five} · 주간 ${q.week}`).join('\n') : '사용량 정보 없음' }
    }
    if (sub === 'status') {
      await refreshRouter($)
      const s = await settings($)
      const p = await read($, pick)
      // The last judgement lives here, not in the panel: judged level, the level sent under the ceiling, judge, time.
      const run = await read($, lastRun)
      const last = run ? `${run.judged ?? '—'}${run.effort && run.effort !== run.judged ? ` → ${run.effort} (ceiling)` : ''} · ${run.by} · ${(run.ms / 1000).toFixed(1)}s${run.error ? ` · ${run.error}` : ''}` : '—'
      const r = await read($, router)
      const fb = r?.fallback ? `\nlast fallback ${new Date(r.fallback.at).toLocaleTimeString()} ${r.fallback.from} → ${r.fallback.to}@${r.fallback.effort}: ${r.fallback.reason}` : ''
      return { text: `router ${r?.mode ?? '?'} · ${r?.text}${fb}\nauto ${s.auto ? 'on' : 'off'} · up to ${s.ceiling}\neffort ${p ? `${p.effort} (${p.by}${p.why ? `, ${p.why}` : ''})` : '—'}\nlast judge ${last}` }
    }
    await togglePanel($)
    return { text: '' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    try {
      if (e.surface === 'terminal' || !(await read($, panel)) || e.props.hasSurvey) return next(e)
      return await renderPanel($, e)
    } catch (error) { await report($, 'panel', error); return next(e) }
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const engine = await next(e)
    if (e.surface === 'terminal') return engine
    try {
      startTicking($)
      const { Box, Text, Button } = $.ui.resolve(e)
      const s = await settings($)
      const p = await read($, pick)
      const until = await read($, cacheUntil)
      const now = await $.clock.now()
      // The desktop gives this slot one short line and cuts the end, so the line is kept to
      // "effort · cache" plus two chips: no glyphs, no wrap, nothing that can push the time off.
      const effortText = (await read($, deciding)) ? 'judging…' : p ? p.effort : '—'
      const r = await read($, router)
      // Not routing through Eddy (safe router, eddy direct, Eddy down) or a GPT call just sent to
      // Claude: the effort and cache give way to one word; /eddy status says why.
      const off = !!r && (r.mode !== 'normal' || (!!r.fallback && now - r.fallback.at < FALLBACK_SHOWN_MS))
      const status = off ? (r!.mode === 'down' ? 'eddy off' : 'direct') : until ? `${effortText} · ${cacheLeft(until, now)}` : effortText
      return (
        <Box flexDirection="row" columnGap={1} alignItems="center">
          {off ? <Text color="error">{status}</Text> : <Text dimColor={!s.auto}>{status}</Text>}
          {/* The desktop draws this as a chip and ignores text styles, so the state is in the label: • on, ◦ off. */}
          <Button key="auto" plain dimColor={!s.auto} onPress={() => { void toggleAuto($) }}>
            {s.auto ? '• Auto' : '◦ Auto'}
          </Button>
          <Button key="settings" plain dimColor label="⚙" onPress={() => { void togglePanel($) }} />
          {engine ?? null}
        </Box>
      ) as RenderElement
    } catch { return engine }
  })
}
