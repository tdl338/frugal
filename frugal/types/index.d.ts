export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** What decided the current main-loop turn's effort. */
export type Verdict = {
  effort?: Effort
  /** Jev's expected level, 0 (low) to 4 (max), and its confidence. */
  score?: number
  confidence?: number
  /** Jev's probability for each level, when it sent them: why an unsure verdict landed where it did. */
  split?: Partial<Record<Effort, number>>
  /** How the score became a level. rounded: confident, the nearest level. pair: unsure, the higher of the two
   *  neighbouring levels that together cleared the probability floor. Absent when the verdict fell back. */
  rule?: 'rounded' | 'pair'
  /** escalated: raised one level above a lowered turn the person then corrected. */
  source: 'jev' | 'inherited' | 'user' | 'escalated' | 'default'
  note?: string
}

export type Stats = {
  judged: number
  applied: number
  fallbacks: number
  timeouts: number
  jevInputTokens: number
  byEffort: Partial<Record<Effort, { turns: number; outputTokens: number }>>
  agentsRouted: number
  routedTo: Partial<Record<string, number>>
  lastRoutes: { type: string; task: string; model: string; why: string }[]
  /** Main-loop turns nobody typed (notifications, continuations) given the capped effort. */
  untypedTurns: number
  /** Corrections ("no, that's wrong") right after a turn frugal lowered, and how many raised the next turn. */
  corrections: number
  escalations: number
  /** Subagents given an effort level, by level. */
  agentEffort: Partial<Record<Effort, number>>
  /** Tool results whose middle was cut, and the characters kept out of context. */
  trimmed: number
  trimmedChars: number
}

declare module 'claude-code' {
  interface PluginState {
    frugal: {
      verdict: Shaped<Verdict>
      stats: Shaped<Stats>
      isOff: boolean
    }
  }
}
