import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { Effort, Stats, Verdict } from '../types'

const LEVELS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const JEV_URL = 'https://api.typesafe.ai/v1/systemone'

const EMPTY: Stats = {
  judged: 0, applied: 0, fallbacks: 0, timeouts: 0, jevInputTokens: 0,
  byEffort: {}, agentsRouted: 0, routedTo: {}, lastRoutes: [],
  untypedTurns: 0, corrections: 0, escalations: 0, agentEffort: {}, trimmed: 0, trimmedChars: 0,
}

const verdict = atom({ plugin: 'frugal', key: 'verdict' } as const, { source: 'default' } as Verdict, { shape: 'verdict-3' })
const stats = atom({ plugin: 'frugal', key: 'stats' } as const, EMPTY, { shape: 'stats-3' })
const isOff = atom({ plugin: 'frugal', key: 'isOff' } as const, false)

// Short replies that continue the last task keep its level, with no Jev call.
const TRIVIAL = /^\s*(y|yes|yep|ok|okay|sure|go|go ahead|continue|proceed|do it|thanks|thank you|lgtm|next|k)[.!\s]*$/i
// Explicit thinking requests from the person win over the judge.
const USER_EFFORT = /\b(ultrathink|think (really |very )?hard(er)?|think deeply)\b/i
// The person saying the last answer was wrong: a lowered turn that drew one of
// these was probably judged too low.
const CORRECTION = /^\s*(no|nope|wrong)\b|\b(that'?s|this is|it'?s) (wrong|not right|incorrect|not it)\b|\bstill (broken|failing|fails|wrong|not working|doesn'?t work|the same)\b|\b(didn'?t|doesn'?t|does not|did not) (work|fix|help)\b|\bnot what i (asked|wanted|meant)\b/i
// Prompts that start a turn without a person typing them.
const AUTOMATIC_ORIGINS = new Set(['task-notification', 'observer'])

// An ordered rubric: position 0..4 is LEVELS[0..4]. Jev answers a score question
// with the probability-weighted expected level and a confidence from its spread.
const EFFORT_RUBRIC: readonly string[] = [
  'Trivial or mechanical: a quick question, a rename, a one-line fix, running a command, formatting, small lookups.',
  'Routine coding: a contained feature or fix in known code, a straightforward explanation, simple refactors.',
  'Non-trivial work: multi-file changes, unfamiliar code, debugging with unclear cause, careful reviews.',
  'Hard problems: subtle bugs (concurrency, state, security), architecture or design decisions, tricky algorithms, advanced math.',
  'Exceptionally hard or high-stakes: deep multi-step reasoning, critical correctness, the person stresses thoroughness.',
]

const MODEL_CRITERIA = {
  haiku: 'Read-only exploration, searching or summarizing files, simple lookups, mechanical edits following a clear spec.',
  sonnet: 'Ordinary implementation, writing tests, moderate refactors, routine debugging with a clear lead.',
  opus: 'Hard reasoning: architecture, subtle bugs, security-sensitive or correctness-critical work, ambiguous specs.',
}

type JevAnswer = {
  type?: string
  choice?: string
  score?: number
  confidence?: number
  probabilities?: Record<string, number>
}
type JevReply = { answers?: Record<string, JevAnswer>; usage?: { input_tokens?: number } }

const cfg = {
  jevModel: 'jev-latest', timeoutMs: 1500, minProbability: 0.6, minScoreConfidence: 0.5, builtinStatus: false,
  untypedEffort: 'medium' as Effort | 'off', escalate: true, trimChars: 12000, trimTools: [] as string[],
  topicTokens: 100000, smartCompact: true,
}

const idx = (l: Effort) => LEVELS.indexOf(l)
const lower = (a: Effort, b: Effort) => (idx(a) <= idx(b) ? a : b)
const oneUp = (l: Effort) => LEVELS[Math.min(LEVELS.length - 1, idx(l) + 1)]!
const isLevel = (x: unknown): x is Effort => typeof x === 'string' && (LEVELS as readonly string[]).includes(x)

/** A Jev call's result. tokens and ms (input tokens it reported, wall time) are there once a request went out. */
type JevCall = { answers: Record<string, JevAnswer>; tokens: number; ms: number } | { fail: string; tokens?: number; ms?: number }

/** Sends Jev one request holding the named questions; the answers, or why there are none. */
async function postJev(
  $: EngineInterface,
  state: unknown,
  questions: Record<string, Record<string, unknown>>,
): Promise<JevCall> {
  const key = await $.env.get('TYPESAFE_API_KEY')
  if (!key) return { fail: 'no TYPESAFE_API_KEY' }
  await update($, stats, s => ({ ...s, judged: s.judged + 1 }))
  const started = Date.now()
  const ms = () => Date.now() - started
  const call = $.http.fetch(JEV_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: cfg.jevModel, state, questions }),
  })
  // The deadline always settles: a cancelled timer counts as the timeout too, so
  // a hung request can never hold the prompt. ($.http.fetch takes no abort
  // signal, so a timed-out request finishes in the background and is ignored.)
  const timer = $.clock.sleep(cfg.timeoutMs).then(
    () => 'timeout' as const,
    () => 'timeout' as const,
  )
  const res = await Promise.race([call, timer]).catch((err: unknown) => ({ err: String(err) }))
  if (res === 'timeout') {
    await update($, stats, s => ({ ...s, timeouts: s.timeouts + 1 }))
    return { fail: 'timeout', ms: ms() }
  }
  if ('err' in res) return { fail: 'network error: ' + res.err.slice(0, 160), ms: ms() }
  if (!res.ok) return { fail: 'HTTP ' + res.status, ms: ms() }
  let body: JevReply
  try { body = JSON.parse(res.text) as JevReply } catch { return { fail: 'bad JSON', ms: ms() } }
  const used = body.usage?.input_tokens ?? 0
  await update($, stats, s => ({ ...s, jevInputTokens: s.jevInputTokens + used }))
  return body.answers ? { answers: body.answers, tokens: used, ms: ms() } : { fail: 'no answer', tokens: used, ms: ms() }
}

/** A choice answer: the option, if its probability clears the floor. */
function readChoice(answer: JevAnswer | undefined, criteria: Record<string, string>): { choice: string; probability: number } | { fail: string } {
  const choice = answer?.choice
  if (choice === undefined || !(choice in criteria)) return { fail: 'no answer' }
  const probability = answer?.probabilities?.[choice] ?? 0
  if (probability < cfg.minProbability) return { fail: 'unsure (' + probability.toFixed(2) + ')' }
  return { choice, probability }
}

/** Jev's per-level probabilities ("0".."4") by level name, to 3 places; undefined when it sent none. */
function splitOf(answer: JevAnswer | undefined): Partial<Record<Effort, number>> | undefined {
  const probs = answer?.probabilities
  if (!probs) return undefined
  const out: Partial<Record<Effort, number>> = {}
  LEVELS.forEach((level, i) => {
    const p = Number(probs[String(i)])
    if (Number.isFinite(p)) out[level] = Math.round(p * 1000) / 1000
  })
  return Object.keys(out).length ? out : undefined
}

type ScoreRead = { effort: Effort; score: number; confidence: number; split?: Partial<Record<Effort, number>>; rule: 'rounded' | 'pair' }

/** An effort score answer: the expected level 0..4, rounded to the nearest level. The split is kept either way. */
function readScore(answer: JevAnswer | undefined): ScoreRead | { fail: string; split?: Partial<Record<Effort, number>> } {
  const score = answer?.score
  const confidence = answer?.confidence
  if (typeof score !== 'number' || typeof confidence !== 'number') return { fail: 'no answer' }
  const split = splitOf(answer)
  if (confidence < cfg.minScoreConfidence) {
    // Split between two neighbouring levels ("high or xhigh") is still an answer: when the pair together clears
    // the probability floor, take the higher of the two, so an unsure verdict never lowers past either.
    const p = (i: number) => Number(answer?.probabilities?.[String(i)] ?? 0)
    let best = -1, sum = 0
    for (let i = 0; i < LEVELS.length - 1; i++) if (p(i) + p(i + 1) > sum) { sum = p(i) + p(i + 1); best = i }
    if (best >= 0 && sum >= cfg.minProbability) return { effort: LEVELS[best + 1]!, score, confidence, split, rule: 'pair' }
    return { fail: 'unsure (' + score.toFixed(2) + ', conf ' + confidence.toFixed(2) + ')', split }
  }
  const index = Math.min(LEVELS.length - 1, Math.max(0, Math.round(score)))
  return { effort: LEVELS[index]!, score, confidence, split, rule: 'rounded' }
}

const effortQuestion = (instructions: string) => ({ type: 'score', instructions, criteria: EFFORT_RUBRIC })

/** Verdicts waiting for their turn, keyed by the prompt text the turn will carry. */
const pending = new Map<string, { seq: number; effort?: Effort; isUntyped?: boolean }>()
/** Per main-loop turn: the effort the judge chose, the engine's own and what was sent. */
const turns = new Map<string, { want?: Effort; base?: Effort; sent?: Effort; isApplied: boolean; isUntyped: boolean }>()
/** Subagent efforts: waiting by the prompt its first turn carries, then by agent id. */
const agentPending = new Map<string, Effort>()
const agentEfforts = new Map<string, Effort>()
/** The last main-loop turn that finished: what it ran at and whether frugal lowered it. */
let lastTurn: { sent?: Effort; isLowered: boolean } | undefined
/** The assistant's last visible reply on the main loop: a prompt that answers it is judged with it. */
let lastAnswer = ''
/** The brief Chatdeck types into a team member at launch: its effort was already picked then. */
const TEAM_BRIEF = /^You are (the lead of the team "|"[^"\n]+", an? [\w-]+ on the team ")/
/** The note Chatdeck types when it brings a member back into its own conversation (Herdr restarted, or a reload):
 *  it only says "carry on", so it runs like a turn nobody typed. FYIs held for the member may come first. */
const RESUME_NOTE = /^(?:\s*<team-fyi>[\s\S]*?<\/team-fyi>\s*)?(?:You were stopped and are resumed now|Herdr restarted|Chatdeck restarted|Your usage limit has reset|Your last turn ended on an API error)/
/**
 * Why the turn is waking, read from the structured markers Chatdeck puts on what it types, never from loose text:
 * person (typed), member (a teammate's <team-message>), watchdog (<team-message from="watchdog">), system (the resume
 * note, the restart and usage-reset notes, or held FYIs that carry no message of their own). A held-report batch is
 * members' own messages, so it stays 'member' and goes to Jev.
 */
export function wakeCause(text: string): NonNullable<Verdict['cause']> {
  const t = text.replace(/^\s*(?:<\/?pasted_content[^>]*>\s*)*/, '')
  if (RESUME_NOTE.test(t)) return 'system'
  const from = /^<team-message\b[^>]*?\bfrom="([^"]*)"/.exec(t)?.[1]
  if (from !== undefined) return from === 'watchdog' ? 'watchdog' : 'member'
  if (/^<team-fyi>[\s\S]*<\/team-fyi>\s*$/.test(t)) return 'system'
  return 'person'
}
/** Nothing a person or a teammate wrote: no effort to judge. */
const isAutomaticCause = (c: Verdict['cause']) => c === 'watchdog' || c === 'system'

/** A command or meta prompt was submitted: the next unmatched main turn is its and runs at the default. */
let isCommandTurnDue = false
let seq = 0

function capped<K, V>(map: Map<K, V>, max: number) {
  while (map.size > max) map.delete(map.keys().next().value!)
}

async function homeDir($: EngineInterface) {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  return home ? home.replace(/\\/g, '/') : undefined
}

/** Jev input price per token, as `/frugal stats` reports it. */
const JEV_USD_PER_TOKEN = 0.042 / 1e6

/** What the stats file holds: everything `/frugal stats` shows, as data. */
export type StatusFile = {
  v: 1
  session: string
  updatedAt: string
  off: boolean
  status: string
  verdict: Verdict
  stats: Stats
  jevCostUsd: number
}

/**
 * Mirrors the status to per-session files, so an external status line can show it:
 * - `<session>.txt`: the one-line status. ccstatusline's Custom Command widget
 *   runs bin/statusline.mjs, which reads the session_id from its stdin and prints it.
 * - `<session>.json`: the status with the verdict and this session's stats
 *   (a StatusFile), for status lines that show more, such as a Herdr panel.
 */
async function mirrorStatus($: EngineInterface, text: string, detail: { off: boolean; verdict: Verdict; stats: Stats }) {
  const home = await homeDir($)
  if (!home) return
  const id = await $.session.id()
  const dir = home + '/.claude/frugal/status/' + id
  await $.fs.write(dir + '.txt', text)
  const file: StatusFile = {
    v: 1, session: id, updatedAt: new Date().toISOString(), status: text, ...detail,
    jevCostUsd: detail.stats.jevInputTokens * JEV_USD_PER_TOKEN,
  }
  await $.fs.write(dir + '.json', JSON.stringify(file, null, 2))
}

/**
 * Appends one typed prompt's verdict to `<session>.verdicts.jsonl` next to the status
 * files, so a chat view can show each message's effort and confidence afterwards.
 */
async function recordVerdict($: EngineInterface, text: string, v: Verdict) {
  const home = await homeDir($)
  if (!home) return
  const id = await $.session.id()
  const path = home + '/.claude/frugal/status/' + id + '.verdicts.jsonl'
  const line = JSON.stringify({ t: new Date().toISOString(), text: text.slice(0, 200), ...v }) + '\n'
  const before = await $.fs.read(path).catch(() => '')
  await $.fs.write(path, (typeof before === 'string' ? before : '') + line)
}

/** A message nobody typed: the last prompt's effort under the untyped-turn ceiling, and no Jev call. */
function skippedVerdict(prev: Verdict): Verdict {
  const eff = untypedEffort(prev)
  return eff ? { effort: eff, source: 'inherited', note: 'skipped: automatic' } : { source: 'default', note: 'skipped: automatic' }
}

function setStatus($: EngineInterface, text: string, detail: { off: boolean; verdict: Verdict; stats: Stats }) {
  // Off by default: an external status line (ccstatusline) shows the mirrored file.
  $.ui.status(cfg.builtinStatus ? text : undefined)
  void mirrorStatus($, text, detail).catch(() => {}) // a failed mirror never affects the session
}

async function showStatus($: EngineInterface) {
  const v = await read($, verdict)
  const s = await read($, stats)
  if (await read($, isOff)) return setStatus($, 'off', { off: true, verdict: v, stats: s })
  const detail = v.score !== undefined && v.confidence !== undefined
    ? ' (' + v.score.toFixed(2) + ', conf ' + v.confidence.toFixed(2) + ')'
    : ''
  const effort = v.effort
    ? 'effort ' + v.effort + (v.source === 'escalated' ? ' ↑ [after correction]' : detail + (v.source === 'inherited' ? ' ↺' : ''))
    : 'effort default' + (v.note ? ' [' + v.note + ']' : '')
  const routed = s.agentsRouted ? ' · ' + s.agentsRouted + ' agents routed' : ''
  const trimmed = s.trimmed ? ' · ' + s.trimmed + ' outputs trimmed' : ''
  setStatus($, effort + routed + trimmed, { off: false, verdict: v, stats: s })
}

/** The effort for a turn nobody typed: the last prompt's, but no higher than the ceiling. */
function untypedEffort(last: Verdict): Effort | undefined {
  if (cfg.untypedEffort === 'off') return undefined
  return last.effort ? lower(last.effort, cfg.untypedEffort) : cfg.untypedEffort
}

function isTrimmedTool(name: string) {
  return cfg.trimTools.some(t => (t.endsWith('*') ? name.startsWith(t.slice(0, -1)) : name === t))
}

/** Keeps the start and end of a long text, cut at line breaks, with a note naming the full copy. */
function cutMiddle(text: string, path: string) {
  const keep = Math.floor(cfg.trimChars * 0.45)
  let head = text.slice(0, keep)
  let tail = text.slice(text.length - keep)
  const headBreak = head.lastIndexOf('\n')
  if (headBreak > keep / 2) head = head.slice(0, headBreak + 1)
  const tailBreak = tail.indexOf('\n')
  if (tailBreak >= 0 && tailBreak < keep / 2) tail = tail.slice(tailBreak + 1)
  const cut = text.slice(head.length, text.length - tail.length)
  const lines = cut.split('\n').length - 1
  const note = '\n[frugal: ' + cut.length + ' characters (' + lines + ' lines) were cut from the middle of this output to save context. '
    + 'The full output is at ' + path + ': read the part you need from there (by line range) instead of running the command again.]\n'
  return { text: head + note + tail, cut: cut.length - note.length }
}

// ---- Compaction: a new topic, and what a summary keeps ----

/** Session text that marks a Chatdeck team member's conversation: nobody watches it to answer a dialog. */
const TEAM_TEXT = /^\s*(?:<\/?pasted_content[^>]*>\s*)*<(?:team-message|team-fyi|hc )/
const TOPIC_CRITERIA = {
  same: 'Continues, follows up or corrects the work the conversation is about.',
  new: 'Starts a different task that needs little of the conversation so far.',
}

/** The conversation's current size, from the status line's figures (no API call). */
async function contextTokens($: EngineInterface): Promise<number> {
  try { return (await $.session.usage()).context.tokens ?? 0 } catch { return 0 }
}

const stripTags = (t: string) => t.replace(/<\/?pasted_content[^>]*>/g, '').trim()
/** A message the person typed (not a tool result, notice, reminder or teammate's message). */
const personText = (m: SessionMessage) => m.role === 'user' && !(m.toolResults && m.toolResults.length) && m.text.trim() !== ''
  && !/^\s*<(system-reminder|command-|local-command|task-notification|team-message|team-fyi|hc |bash-)/.test(stripTags(m.text))

/** Files the conversation changed: Edit/Write calls, and edit()/write() inside REPL scripts. */
function changedFiles(messages: readonly SessionMessage[]): string[] {
  const out = new Set<string>()
  for (const m of messages) for (const u of m.toolUses ?? []) {
    const p = u.input?.['file_path'] ?? u.input?.['notebook_path']
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(u.tool) && typeof p === 'string') out.add(p)
    const code = typeof u.input?.['code'] === 'string' ? u.input['code'] as string : ''
    for (const x of code.matchAll(/\b(?:edit|write)\(\s*['"`]([^'"`$]+)['"`]/g)) out.add(x[1]!)
  }
  return [...out].slice(0, 80)
}

/** Links, PRs and branches the conversation names, so a summary keeps them exactly. */
function references(messages: readonly SessionMessage[]): string[] {
  const out = new Set<string>()
  for (const m of messages) {
    const text = m.text + ' ' + (m.toolUses ?? []).map(u => u.text ?? '').join(' ')
    for (const x of text.matchAll(/https?:\/\/[^\s)>\]"'`]+/g)) if (x[0].length < 200) out.add(x[0].replace(/[.,;:]+$/, ''))
  }
  return [...out].slice(-40)
}

/**
 * Before a compaction: saves a handoff file (the person's messages in full, the files changed, the links named and
 * the last answer) and returns the instructions that tell the summary what to keep, and where that file is.
 */
async function compactionBrief($: EngineInterface, messages: readonly SessionMessage[]): Promise<string> {
  const said = messages.filter(personText).map(m => stripTags(m.text))
  const files = changedFiles(messages)
  const refs = references(messages)
  const lastAnswer = [...messages].reverse().find(m => m.role === 'assistant' && m.text.trim())?.text ?? ''
  // A Chatdeck team member: its work comes from teammates' messages and the board, not the person.
  const isTeam = messages.some(m => m.role === 'user' && TEAM_TEXT.test(m.text))
  let path = ''
  const home = await homeDir($)
  if (home) {
    path = home + '/.claude/frugal/handoff/' + (await $.session.id()) + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md'
    const body = ['# Before this compaction', '',
      '## What the person said, in order', '', ...said.map((t, i) => (i + 1) + '. ' + t.replace(/\n/g, '\n   ')), '',
      '## Files changed', '', ...(files.length ? files.map(f => '- ' + f) : ['- none']), '',
      '## Links named', '', ...(refs.length ? refs.map(r => '- ' + r) : ['- none']), '',
      '## Last answer', '', lastAnswer.slice(-6000), ''].join('\n')
    await $.fs.write(path, body).catch(() => { path = '' })
  }
  return [
    'Frugal\'s notes for this summary:',
    '- Keep every instruction, preference and constraint the person gave that still applies, in their words where short, and each decision with its reason.',
    '- Keep what is unfinished, what waits on whom, and what was about to happen next.',
    '- Keep identifiers exactly: file paths, branch names, PR and issue numbers, URLs, IDs, and commands that worked.',
    ...(isTeam ? ['- This is a Chatdeck team member. Keep its board task (id and title), the branch and worktree it works in, the requests it asked or owes (R numbers, with who), what it already reported, and the step it was on. The team rules come back after the summary by themselves: do not repeat them.'] : []),
    '- Drop tool output, attempts that were superseded, and explanations already acted on.',
    files.length ? '- Files changed in this conversation: ' + files.join(', ') : '',
    path ? '- The person\'s messages in full, the files changed and the links named are saved in ' + path + '. End the summary with that path, so a detail can be read back from it instead of asked again.' : '',
  ].filter(Boolean).join('\n')
}

/** A new topic in a long conversation: offer to compact before the prompt goes, so the new work starts small. */
async function offerTopicCompaction($: EngineInterface, tokens: number): Promise<'off' | 'compact' | undefined> {
  const choice = await $.ui.ask('This looks like a new topic, and the conversation holds ' + Math.round(tokens / 1000) + 'k tokens that every step reads again. Compact it once this reply is done?',
    { header: 'New topic', options: ['Compact after this reply', 'Leave it', 'Not this session'] }).catch(() => 'Send as is')
  if (choice === 'Not this session') return 'off'
  return choice === 'Compact after this reply' ? 'compact' : undefined
}

/**
 * Compacts once the first reply on a new topic is done. The engine compacts only between turns: never from a
 * prompt.submit hook, so not before the prompt goes.
 */
async function compactForTopic($: EngineInterface, text: string) {
  const why = 'The person has just started a new topic: "' + stripTags(text).replace(/\s+/g, ' ').slice(0, 300) + '". Keep that latest exchange in full. Summarize the earlier work briefly (what was done, what is still open, standing preferences); keep detail only where it bears on the new topic.'
  const r = await $.session.compact({ instructions: why }).catch((err: unknown) => ({ skip: String(err).slice(0, 200) }))
  if ('skip' in r && r.skip) $.ui.toast("Couldn't compact (" + r.skip + '). Run /compact yourself if you like.')
}

export const register: Register = (on, options) => {
  const judgeEnabled = options.judgeEnabled !== false
  const routingEnabled = options.routingEnabled !== false
  const subagentEffortEnabled = options.subagentEffort !== false
  cfg.minProbability = typeof options.minProbability === 'number' ? options.minProbability : 0.6
  cfg.minScoreConfidence = typeof options.minScoreConfidence === 'number' ? options.minScoreConfidence : 0.5
  cfg.builtinStatus = options.builtinStatus === true
  cfg.timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 1500
  cfg.jevModel = typeof options.jevModel === 'string' ? options.jevModel : 'jev-latest'
  cfg.untypedEffort = options.untypedEffort === 'off' || isLevel(options.untypedEffort) ? options.untypedEffort : 'medium'
  cfg.escalate = options.escalateOnCorrection !== false
  cfg.trimChars = typeof options.trimChars === 'number' && options.trimChars >= 0 ? options.trimChars : 12000
  cfg.trimTools = (typeof options.trimTools === 'string' ? options.trimTools : 'Bash,PowerShell,Grep,Glob,REPL,Poll,mcp__*')
    .split(',').map(t => t.trim()).filter(Boolean)
  cfg.topicTokens = typeof options.topicCompactTokens === 'number' && options.topicCompactTokens >= 0 ? options.topicCompactTokens : 100000
  cfg.smartCompact = options.smartCompact !== false
  /** Set once the conversation shows it is a Chatdeck team member's: no dialogs there. */
  let isTeamSession = false
  /** "Not this session" turns the new-topic question off until the session restarts. */
  let topicAsk = true
  /** The prompt of a new topic the person chose to compact for: compacted when its turn completes. */
  let compactAfter: string | undefined
  const exploreModel = typeof options.exploreModel === 'string' ? options.exploreModel : 'haiku'
  const workerModel = typeof options.workerModel === 'string' ? options.workerModel : 'sonnet'

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'frugal', description: 'frugal: stats | on | off' })
    await showStatus($)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // Leave the file empty rather than stale; the widget then shows nothing.
    const home = await homeDir($)
    if (home) {
      const dir = home + '/.claude/frugal/status/' + e.sessionId
      await $.fs.write(dir + '.txt', '').catch(() => {})
      // Keep the session's stats (the weekly savings estimate reads them); mark it ended.
      const s = await read($, stats).catch(() => EMPTY)
      await $.fs.write(dir + '.json', JSON.stringify({ v: 1, session: e.sessionId, updatedAt: new Date().toISOString(), ended: true, status: '', stats: s, jevCostUsd: s.jevInputTokens * JEV_USD_PER_TOKEN })).catch(() => {})
    }
    return next(e)
  })

  on('command.run', { command: 'frugal' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'off' || arg === 'on') {
      await update($, isOff, () => arg === 'off')
      await showStatus($)
      return { text: 'frugal is ' + arg + '.' }
    }
    const s = await read($, stats)
    const rows = LEVELS.filter(l => s.byEffort[l]).map(l => {
      const b = s.byEffort[l]!
      return '  ' + l.padEnd(7) + b.turns + ' turns, ' + b.outputTokens + ' output tokens'
    })
    const routes = Object.entries(s.routedTo).map(([m, n]) => m + ': ' + n).join(', ')
    const agentEffort = LEVELS.filter(l => s.agentEffort[l]).map(l => l + ': ' + s.agentEffort[l]).join(', ')
    return {
      text: [
        'stats (this session)',
        'Prompts sent to Jev: ' + s.judged + ', turns whose effort it changed: ' + s.applied + ', fallbacks to default: ' + s.fallbacks + ' (' + s.timeouts + ' timeouts)',
        'Jev input tokens: ' + s.jevInputTokens + ' (≈ $' + (s.jevInputTokens * JEV_USD_PER_TOKEN).toFixed(6) + (s.timeouts ? ', plus timed-out calls, not counted' : '') + ')',
        'Main-loop turns by effort actually sent:',
        ...(rows.length ? rows : ['  (none yet)']),
        'Turns nobody typed, capped at ' + cfg.untypedEffort + ': ' + s.untypedTurns,
        'Corrections after a lowered turn: ' + s.corrections + ' (next turn raised: ' + s.escalations + ')',
        'Subagents routed: ' + s.agentsRouted + (routes ? ' (' + routes + ')' : '') + (agentEffort ? '; effort set: ' + agentEffort : ''),
        ...s.lastRoutes.map(r => '  ' + r.type + ' "' + r.task + '" → ' + r.model + ' (' + r.why + ')'),
        'Tool outputs trimmed: ' + s.trimmed + ' (' + s.trimmedChars + ' characters kept out of context)',
      ].join('\n'),
    }
  })

  // Effort judge: one Jev call per typed prompt. The verdict is held for the
  // turn that carries this prompt's text and applied to that turn alone.
  on('prompt.submit', async ($, e, next) => {
    const mine = ++seq
    const prev = await read($, verdict)
    const isAutomatic = AUTOMATIC_ORIGINS.has(e.origin.kind) || (!!e.isMeta && !e.command)
    if (isAutomatic) {
      // A notification nobody typed: no Jev call, and the status keeps the last
      // typed prompt's verdict.
      pending.set(e.text, { seq: mine, effort: untypedEffort(prev), isUntyped: true })
      capped(pending, 10)
      void recordVerdict($, e.text, { ...skippedVerdict(prev), cause: 'system' }).catch(() => {})
      return next(e)
    }
    if (e.command) isCommandTurnDue = true
    const cause = e.command ? 'person' : wakeCause(e.text)
    const off = !judgeEnabled || !!e.command || (await read($, isOff))
    if (off) {
      // A typed prompt still claims its turn, so it isn't taken for an untyped one.
      if (!e.command) pending.set(e.text, { seq: mine })
      capped(pending, 10)
      await update($, verdict, () => ({ source: 'default' as const, note: e.command ? 'command' : undefined }))
      await showStatus($)
      return next(e)
    }
    // A correction right after a turn frugal lowered: count it, and run this
    // turn at least one level above that one.
    const floor = cfg.escalate && !isAutomaticCause(cause) && lastTurn?.isLowered && lastTurn.sent && CORRECTION.test(e.text) ? oneUp(lastTurn.sent) : undefined
    if (floor) await update($, stats, s => ({ ...s, corrections: s.corrections + 1 }))
    if (TEAM_BRIEF.test(e.text) || RESUME_NOTE.test(e.text) || TEAM_TEXT.test(e.text)) isTeamSession = true
    // A long conversation and a prompt the person typed: the same Jev call also asks whether it starts a new topic.
    // Not for a prompt a plugin sent.
    const offerable = topicAsk && !isTeamSession && !e.isMeta && e.origin.kind !== 'plugin'
    const tokens = cfg.topicTokens > 0 && offerable ? await contextTokens($) : 0
    const askTopic = cfg.topicTokens > 0 && tokens >= cfg.topicTokens
    let isNewTopic = false
    let v: Verdict
    let call: Pick<Verdict, 'jevTokens' | 'jevMs'> = {}
    // An automatic message carries nothing to judge: no Jev call, even if its text mentions an effort or a correction.
    if (isAutomaticCause(cause)) {
      v = skippedVerdict(prev)
    } else if (USER_EFFORT.test(e.text)) {
      v = { source: 'user', note: 'you asked' }
    } else if (TEAM_BRIEF.test(e.text)) {
      v = { source: 'default', note: 'team brief: effort set at launch' }
    } else if (TRIVIAL.test(e.text) && prev.effort && prev.source !== 'default') {
      v = { effort: prev.effort, score: prev.score, confidence: prev.confidence, split: prev.split, rule: prev.rule, source: 'inherited' }
    } else {
      // A reply to the assistant ("weight based, no doses", "option 1") means little alone: send what it answers.
      const state: Record<string, unknown> = { request: e.text.slice(0, 8000), previous_effort: prev.effort ?? 'unknown' }
      if (lastAnswer) state.assistant_previous_message = lastAnswer.length > 3000 ? '…' + lastAnswer.slice(-3000) : lastAnswer
      const got = await postJev($, state, {
        pick: effortQuestion('This is a request a developer sent to an AI coding assistant. How much reasoning effort should the assistant spend on it? Rate the lowest level that will still get it right.' +
          (lastAnswer ? ' The request may be a reply to the assistant\'s previous message (included): judge the work the reply leads to, in that context.' : '')),
        ...(askTopic ? { topic: { type: 'choice', instructions: 'A developer is in a long conversation with an AI coding assistant. Does this request continue the current work, or start a different task that needs little of the conversation so far?' + (lastAnswer ? ' The assistant\'s previous message is included.' : ''), criteria: TOPIC_CRITERIA } } : {}),
      })
      if (got.tokens !== undefined) call.jevTokens = got.tokens
      if (got.ms !== undefined) call.jevMs = got.ms
      if (askTopic && !('fail' in got)) { const tp = readChoice(got.answers.topic, TOPIC_CRITERIA); isNewTopic = !('fail' in tp) && tp.choice === 'new' }
      const s = 'fail' in got ? got : readScore(got.answers.pick)
      if ('fail' in s) await update($, stats, st => ({ ...st, fallbacks: st.fallbacks + 1 }))
      // Keep Jev's split even when it fell back, so an unsure verdict can be explained later.
      v = 'fail' in s
        ? { source: 'default', note: s.fail, ...('split' in s && s.split ? { split: s.split } : {}) }
        : { source: 'jev', effort: s.effort, score: s.score, confidence: s.confidence, split: s.split, rule: s.rule }
    }
    // The default effort is never lowered, so only a lowered verdict is raised.
    if (floor && v.effort && idx(v.effort) < idx(floor)) {
      v = { source: 'escalated', effort: floor, note: 'after correction' }
      await update($, stats, s => ({ ...s, escalations: s.escalations + 1 }))
    }
    v = { ...v, cause, ...call }
    // Each prompt's verdict waits for its own turn, so verdicts can't swap.
    pending.set(e.text, { seq: mine, effort: v.effort })
    void recordVerdict($, e.text, v).catch(() => {}) // the per-message history; a failed write never affects the session
    capped(pending, 10)
    // The status line shows the newest prompt's verdict: a slower, older
    // judgement finishing late doesn't overwrite it.
    // An automatic message leaves the status on the last real verdict, so the next "ok" doesn't inherit its cap.
    if (mine === seq && !isAutomaticCause(cause)) {
      await update($, verdict, () => v)
      await showStatus($)
    }
    if (isNewTopic) {
      const choice = await offerTopicCompaction($, tokens)
      if (choice === 'off') topicAsk = false
      // The turn this prompt starts compacts when it completes.
      if (choice === 'compact') compactAfter = e.text
    }
    return next(e)
  }).catch(($, e, next) => next(e)) // a judge failure never blocks a prompt

  // Every compaction of the main conversation (/compact, the engine's threshold, a plugin, Chatdeck's watchdog): save a
  // handoff file first and tell the summary what to keep and where that file is. Instructions already given stay first.
  on('session.compact', async ($, e, next) => {
    if (!cfg.smartCompact || e.trigger === 'precompute' || e.agentId !== undefined) return next(e)
    if (!Array.isArray(e.messages)) return next(e)
    const brief = await compactionBrief($, e.messages)
    return next({ ...e, instructions: [e.instructions, brief].filter(Boolean).join('\n\n') })
  }).catch(($, e, next) => next(e)) // a failed brief never blocks a compaction

  // Bind each main-loop turn to the verdict for its own prompt. A turn no
  // prompt claims (a continuation) counts as untyped; a command's runs at the
  // default. A subagent's first turn picks up the effort judged at its spawn.
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const effort = agentPending.get(e.text)
      if (effort) {
        agentPending.delete(e.text)
        agentEfforts.set(e.agentId, effort)
        capped(agentEfforts, 50)
      }
      return next(e)
    }
    const p = pending.get(e.text)
    pending.delete(e.text)
    let want = p?.effort
    let isUntyped = !!p?.isUntyped
    if (!p && isCommandTurnDue) {
      want = undefined
    } else if (!p) {
      want = untypedEffort(await read($, verdict))
      isUntyped = true
    }
    isCommandTurnDue = false
    turns.set(e.turnId, { want, isApplied: false, isUntyped })
    capped(turns, 20)
    return next(e)
  })

  // Apply the turn's own verdict to each of its model requests, and record
  // the effort actually sent. A subagent's requests get its own level.
  on('turn.step', async function* ($, e, next) {
    const sent = typeof e.effort === 'string' ? e.effort : undefined
    if (e.agentId !== undefined) {
      const want = agentEfforts.get(e.agentId)
      const canSet = sent !== undefined && want !== undefined && want !== sent && !(await read($, isOff))
      return yield* next(canSet ? { ...e, effort: want } : e)
    }
    const t = turns.get(e.turnId)
    if (!t) return yield* next(e)
    const canSet = sent !== undefined && t.want !== undefined && t.want !== sent && !(await read($, isOff))
    t.base = t.base ?? sent
    t.sent = canSet ? t.want : sent
    if (canSet) t.isApplied = true
    return yield* next(canSet ? { ...e, effort: t.want } : e)
  })

  on('turn.complete', async ($, e, next) => {
    const t = e.agentId === undefined ? turns.get(e.turnId) : undefined
    if (e.agentId === undefined && !e.isAborted && e.answer) lastAnswer = e.answer
    if (t) {
      turns.delete(e.turnId)
      const level = t.sent
      lastTurn = { sent: level, isLowered: t.isApplied && !!level && !!t.base && idx(level) < idx(t.base) }
      const out = e.usage?.output_tokens ?? 0
      await update($, stats, s => {
        const b = level ? (s.byEffort[level] ?? { turns: 0, outputTokens: 0 }) : undefined
        return {
          ...s,
          applied: s.applied + (t.isApplied ? 1 : 0),
          untypedTurns: s.untypedTurns + (t.isUntyped && t.isApplied ? 1 : 0),
          byEffort: level && b ? { ...s.byEffort, [level]: { turns: b.turns + 1, outputTokens: b.outputTokens + out } } : s.byEffort,
        }
      })
    }
    const done = await next(e)
    // The first reply on a new topic is done: compact now, if the person chose to.
    if (compactAfter !== undefined && e.agentId === undefined) {
      const text = compactAfter
      compactAfter = undefined
      if (!e.isAborted) await compactForTopic($, text)
    }
    return done
  })

  // Subagents: pick a model when none was named, and an effort level, in one
  // Jev request. agent.spawn runs after the Agent call's permission check, so
  // auto mode reviews the call as written.
  on('agent.spawn', async ($, e, next) => {
    if (e.fork || e.isTeammate || (await read($, isOff))) return next(e)
    const type = e.subagentType
    if (type === 'Plan') return next(e) // keep reasoning-heavy planning on the session model
    const isRouting = routingEnabled && !e.model
    if (!isRouting && !subagentEffortEnabled) return next(e)
    const questions: Record<string, Record<string, unknown>> = {}
    if (isRouting) {
      questions.pick = {
        type: 'choice',
        instructions: 'This task is being delegated to a sub-agent of an AI coding assistant. Which model tier is the cheapest one that will do it well?',
        criteria: MODEL_CRITERIA,
      }
    }
    if (subagentEffortEnabled) {
      questions.effort = effortQuestion('This task is being delegated to a sub-agent of an AI coding assistant. How much reasoning effort should the sub-agent spend on it? Rate the lowest level that will still get it right.')
    }
    const got = judgeEnabled
      ? await postJev($, { subagent_type: type, description: e.description, task: e.prompt.slice(0, 6000) }, questions)
      : { fail: 'judge off' }

    let model = e.model
    if (isRouting) {
      const c = 'fail' in got ? got : readChoice(got.answers.pick, MODEL_CRITERIA)
      model = 'fail' in c ? (type === 'Explore' ? exploreModel : workerModel) : c.choice
      const why = 'fail' in c ? 'fallback: ' + c.fail : 'jev ' + c.probability.toFixed(2)
      const routed = model
      await update($, stats, s => ({
        ...s,
        agentsRouted: s.agentsRouted + 1,
        routedTo: { ...s.routedTo, [routed]: (s.routedTo[routed] ?? 0) + 1 },
        lastRoutes: [...s.lastRoutes, { type, task: e.description.slice(0, 40), model: routed, why }].slice(-5),
      }))
    }
    let effort: Effort | undefined
    if (subagentEffortEnabled) {
      const s = 'fail' in got ? got : readScore(got.answers.effort)
      effort = 'fail' in s ? (type === 'Explore' ? 'low' : undefined) : s.effort
    }
    const rewritten = isRouting ? { ...e, model } : e
    if (effort) {
      // Its first turn may start before the spawn resolves: it is matched by
      // the prompt it carries, and the id the spawn answers covers the rest.
      agentPending.set(rewritten.prompt, effort)
      capped(agentPending, 20)
      const level = effort
      await update($, stats, s => ({ ...s, agentEffort: { ...s.agentEffort, [level]: (s.agentEffort[level] ?? 0) + 1 } }))
    }
    await showStatus($)
    const res = await next(rewritten)
    if (effort && res.agentId) {
      agentEfforts.set(res.agentId, effort)
      capped(agentEfforts, 50)
    }
    return res
  }).catch(($, e, next) => next(e)) // routing fails open

  // Trim long tool results before they are stored, so neither this turn nor any
  // later one pays for the middle. The full text goes to a file first; if that
  // write fails the result is kept whole.
  on('session.append', { door: 'tool-result' }, async ($, e, next) => {
    if (!cfg.trimChars || e.origin.kind !== 'tool' || !isTrimmedTool(e.origin.tool) || (await read($, isOff))) return next(e)
    const blocks = e.message.content
    const isLong = (t: unknown) => typeof t === 'string' && t.length > cfg.trimChars
    const hasLong = blocks.some(b => b.type === 'tool_result' && (isLong(b.content)
      || (Array.isArray(b.content) && (b.content as { type?: string; text?: unknown }[]).some(c => c.type === 'text' && isLong(c.text)))))
    if (!hasLong) return next(e)
    const home = await homeDir($)
    if (!home) return next(e)
    const dir = home + '/.claude/frugal/output/' + (await $.session.id()) + '/'
    let n = 0
    let cutTotal = 0
    const cut = async (text: string) => {
      const path = dir + e.uuid + '-' + n++ + '.txt'
      await $.fs.write(path, text)
      const r = cutMiddle(text, path)
      cutTotal += r.cut
      return r.text
    }
    const content = []
    for (const b of blocks) {
      if (b.type !== 'tool_result') { content.push(b); continue }
      if (typeof b.content === 'string') {
        content.push(isLong(b.content) ? { ...b, content: await cut(b.content) } : b)
      } else if (Array.isArray(b.content)) {
        const inner = []
        for (const c of b.content as { type?: string; text?: unknown }[]) {
          inner.push(c.type === 'text' && typeof c.text === 'string' && isLong(c.text) ? { ...c, text: await cut(c.text) } : c)
        }
        content.push({ ...b, content: inner })
      } else {
        content.push(b)
      }
    }
    const saved = cutTotal
    await update($, stats, s => ({ ...s, trimmed: s.trimmed + 1, trimmedChars: s.trimmedChars + saved }))
    await showStatus($)
    return next({ ...e, message: { ...e.message, content } })
  }).catch(($, e, next) => next(e)) // a failed trim keeps the result whole
}
