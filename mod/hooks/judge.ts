export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export type Settings = {
  /** Judge every prompt and set the main session's effort. */
  auto: boolean
  /** The highest effort Auto sets. */
  ceiling: Effort
}

export const DEFAULT_SETTINGS: Settings = { auto: true, ceiling: 'xhigh' }

export type Verdict = { effort: Effort; sure?: number; why: string }

const isEffort = (value: unknown): value is Effort => EFFORTS.includes(value as Effort)

export function normalize(raw: unknown): Settings {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  // Ceilings below high are not offered; an older stored one is raised to high.
  const ceiling = isEffort(r.ceiling) ? r.ceiling : DEFAULT_SETTINGS.ceiling
  return {
    auto: typeof r.auto === 'boolean' ? r.auto : DEFAULT_SETTINGS.auto,
    ceiling: EFFORTS.indexOf(ceiling) < EFFORTS.indexOf('high') ? 'high' : ceiling,
  }
}

export const JUDGE_SYSTEM = [
  'Assign a reasoning budget to the next request for a coding assistant.',
  'Use low for social replies and facts that need no investigation.',
  'Use medium for one precisely specified action with a predictable result.',
  'Use high for ordinary implementation, debugging, independent investigation, or review.',
  'Use xhigh for unresolved failures and changes that cross several interfaces.',
  'Use max for consequential architectural decisions or a failure that survived earlier fixes.',
  'Take previous replies and explicit requests for depth into account.',
  'Return a JSON object with effort (low, medium, high, xhigh or max), sure (0 to 1), and why (a short phrase in the user\'s language).',
].join('\n')

/** "Still broken": judged again even when short. */
export function looksLikeRetry(text: string): boolean {
  return /안\s*[돼되]|다시|틀렸|아직|여전|그대로|실패|\bstill\b|\bagain\b|\bwrong\b|\bbroken\b|n['’]?t work|\bfail/i.test(text)
}

export function isShortFollowUp(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length > 0 && trimmed.length <= 12 && trimmed.split(/\s+/).length <= 2
}

/** Effort is set on Claude models only; a routed GPT model takes its effort from its name. */
export function isClaudeModel(model: string): boolean {
  return /^(claude-|opus|sonnet|haiku|fable)/i.test(model) && !/@/.test(model)
}

export function shouldJudge(input: { text: string; human: boolean; auto: boolean; model: string; hostCommand: boolean; hasAttachments: boolean; current: { by: string } | null; assistantTail: string }): boolean {
  if (!input.auto || !input.human || input.hostCommand || !isClaudeModel(input.model)) return false
  if (!input.text.trim() && !input.hasAttachments) return false
  // "ㅇㅋ", "go": the running effort stands, unless it answers a question or reports a failure.
  const followUp = input.current && input.current.by !== 'manual' && !input.hasAttachments && isShortFollowUp(input.text) &&
    !looksLikeRetry(input.text) && !input.assistantTail.slice(-400).includes('?')
  return !followUp
}

export function judgeContext(input: { model: string; effort: Effort | null; lastUser?: string; lastAssistant?: string; next: string }): string {
  const recent = [input.lastUser && `user: ${input.lastUser.slice(0, 400)}`, input.lastAssistant && `assistant: ${input.lastAssistant.slice(-2000)}`].filter(Boolean).join('\n')
  return [
    `Current: ${input.model} / ${input.effort ?? 'medium'}`,
    recent && `Recent conversation:\n${recent}`,
    `Next message:\n${input.next.slice(0, 2000)}`,
  ].filter(Boolean).join('\n\n')
}

/** The first JSON object in the answer that names an effort; prose and fences around it are fine. */
export function parseVerdict(text: string): Verdict | undefined {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      const value = JSON.parse(text.slice(start, end + 1))
      if (isEffort(value?.effort)) {
        const sure = typeof value.sure === 'number' && value.sure >= 0 && value.sure <= 1 ? value.sure : undefined
        const why = typeof value.why === 'string' ? value.why.slice(0, 60) : ''
        return { effort: value.effort, sure, why }
      }
    } catch { /* Some models leave trailing punctuation in the JSON. */ }
  }
  const loose = /"effort"\s*:\s*"(low|medium|high|xhigh|max)"/.exec(text)
  return loose ? { effort: loose[1] as Effort, why: '' } : undefined
}

/** The verdict, capped at the ceiling. */
export function finalEffort(verdict: Verdict, s: Settings): { effort: Effort; why: string; judged: Effort } {
  const level = EFFORTS[Math.min(EFFORTS.indexOf(verdict.effort), EFFORTS.indexOf(s.ceiling))]!
  return { effort: level, why: level === verdict.effort ? verdict.why : `${verdict.effort}→${level}`, judged: verdict.effort }
}

/** "42m", "3m", "<1m" or "cold". */
export function cacheLeft(expiresAt: number, now: number): string {
  const ms = expiresAt - now
  if (ms <= 0) return 'cold'
  const minutes = Math.floor(ms / 60000)
  return minutes < 1 ? '<1m' : `${minutes}m`
}
