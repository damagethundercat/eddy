export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** The main session's effort, as Auto judged it or the person set it in the app. */
export type Pick = { effort: Effort; by: 'auto' | 'manual'; why: string; at: number; judgedBy?: 'haiku' | 'jev'; ms?: number }

/** The last judge call, for the settings panel. */
export type JudgeRun = { at: number; by: 'haiku' | 'jev'; ms: number; judged?: Effort; effort?: Effort; error?: string }

/**
 * How Claude reaches Anthropic now. normal: through Eddy. safe: Eddy's safe router (it kept crashing;
 * GPT calls go to Claude). direct: no Eddy in settings (`eddy direct`). down: Eddy is set but not answering.
 */
export type RouteMode = 'normal' | 'safe' | 'direct' | 'down'

/** The newest ChatGPT call Eddy sent to Claude instead. */
export type Fallback = { at: number; from: string; to: string; effort: string; reason: string }

/** A plan limit window: used percent and when it starts over (epoch ms). */
export type QuotaWindow = { used: number; resetsAt: number | null } | null
export type Quota = { at: number; five: QuotaWindow; week: QuotaWindow } | null
export type Quotas = { claude?: Quota; codex?: Quota }

export type RouterInfo = { ok: boolean; text: string; at: number; mode: RouteMode; reason?: string; fallback?: Fallback | null; quota?: Quotas }

declare module 'claude-code' {
  interface PluginState {
    eddy: {
      pick: Pick | null
      deciding: boolean
      /** When the main model's prompt cache lapses (epoch ms). */
      cacheUntil: number | null
      panel: boolean
      lastRun: JudgeRun | null
      router: RouterInfo | null
      /** The effort the app last sent, to tell a change made in the app from ours. */
      appEffort: string | null
      model: string | null
      rev: number
    }
  }
}
