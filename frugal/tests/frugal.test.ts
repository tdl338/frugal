import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'


const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' } as const })

const SPAWN = { tool_use_id: 't1', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-5', background: false, fork: false } as const

function jevScore(score: number, confidence: number, probabilities: Record<string, number> = {}) {
  return () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({
    model: 'jev-1.14.0',
    answers: { pick: { type: 'score', score, confidence, legend: {}, probabilities } },
    usage: { input_tokens: 150, output_tokens: 3 },
  }) } })
}

function jev(choice: string, p: number) {
  return () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({
    model: 'jev-1.14.0',
    answers: { pick: { type: 'choice', choice, confidence: p, probabilities: { [choice]: p } } },
    usage: { input_tokens: 120, output_tokens: 3 },
  }) } })
}

test('no API key: Explore falls back to haiku, others to sonnet', async ($, on) => {
  const statuses: string[] = []
  const seen: (string | undefined)[] = []
  on('ui.status', (_, e) => { statuses.push(String((e as { text?: string }).text)); return { value: undefined } })
  on('env.get', () => ({ value: undefined }))
  on('agent.spawn', (_, e) => { seen.push(e.model); return { model: e.model ?? 'parent', agentId: 'a' } })
  await $.agent.spawn({ ...SPAWN, subagentType: 'Explore', description: 'd', prompt: 'find x' })
  await $.agent.spawn({ ...SPAWN, subagentType: 'general-purpose', description: 'd', prompt: 'do y' })
  expect(seen).toEqual(['haiku', 'sonnet'])
})

test('Jev picks the subagent model; an explicit model is kept; Plan is left alone', async ($, on) => {
  const statuses: string[] = []
  const seen: (string | undefined)[] = []
  on('ui.status', (_, e) => { statuses.push(String((e as { text?: string }).text)); return { value: undefined } })
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', jev('opus', 0.9))
  on('agent.spawn', (_, e) => { seen.push(e.model); return { model: e.model ?? 'parent', agentId: 'a' } })
  await $.agent.spawn({ ...SPAWN, subagentType: 'general-purpose', description: 'd', prompt: 'race condition' })
  await $.agent.spawn({ ...SPAWN, subagentType: 'Explore', description: 'd', prompt: 'x', model: 'sonnet' })
  await $.agent.spawn({ ...SPAWN, subagentType: 'Plan', description: 'd', prompt: 'p' })
  expect(seen).toEqual(['opus', 'sonnet', undefined])
})

test('effort judge: confident verdict is kept, unsure one falls back, "ok" inherits', { options: { builtinStatus: true } }, async ($, on) => {
  const statuses: string[] = []
  let reply = jevScore(0.08, 0.95)
  on('ui.status', (_, e) => { statuses.push(String((e as { text?: string }).text)); return { value: undefined } })
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', () => reply())
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('rename foo to bar in utils.ts'))
  expect(statuses.at(-1)).toBe('effort low (0.08, conf 0.95)')
  await $.prompt.submit(typed('ok'))
  expect(statuses.at(-1)).toBe('effort low (0.08, conf 0.95) ↺')
  reply = jevScore(2.4, 0.3)
  await $.prompt.submit(typed('why does the cache sometimes return stale data?'))
  expect(statuses.at(-1)).toBe('effort default [unsure (2.40, conf 0.30)]')
  reply = jevScore(3.03, 0.96)
  await $.prompt.submit(typed('solve a hard differential equation'))
  expect(statuses.at(-1)).toBe('effort xhigh (3.03, conf 0.96)')
  reply = jevScore(1.53, 0.56)
  await $.prompt.submit(typed('fix all five'))
  expect(statuses.at(-1)).toBe('effort high (1.53, conf 0.56)')
  // Split between neighbours (high 0.30, xhigh 0.44): the higher of the pair; spread wide: still the default.
  reply = jevScore(2.4, 0.38, { 0: 0.01, 1: 0.17, 2: 0.3, 3: 0.44, 4: 0.08 })
  await $.prompt.submit(typed('weight based and time based calculators, no doses'))
  expect(statuses.at(-1)).toBe('effort xhigh (2.40, conf 0.38)')
  reply = jevScore(2.0, 0.25, { 0: 0.2, 1: 0.2, 2: 0.2, 3: 0.2, 4: 0.2 })
  await $.prompt.submit(typed('something vague'))
  expect(statuses.at(-1)).toBe('effort default [unsure (2.00, conf 0.25)]')
})

test('a team brief Chatdeck types at launch is not judged', { options: { builtinStatus: true } }, async ($, on) => {
  const statuses: string[] = []
  let calls = 0
  on('ui.status', (_, e) => { statuses.push(String((e as { text?: string }).text)); return { value: undefined } })
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', () => { calls++; return jevScore(0.1, 0.9)() })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('You are the lead of the team "X" (team id x). Goal: build it.'))
  expect(calls).toBe(0)
  expect(statuses.at(-1)).toContain('effort default')
})

/** An engine with a Jev stub and an in-memory history file; rows() is the verdict log so far. */
function harness($: Engine, on: On, reply: () => unknown, opts: { sleep?: () => unknown } = {}) {
  const files = new Map<string, string>()
  const calls = { jev: 0 }
  const statuses: string[] = []
  on('ui.status', (_, e) => { statuses.push(String((e as { text?: string }).text)); return { value: undefined } })
  on('env.get', (_, e) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? '/home/me' : 'k' }))
  on('session.id', () => ({ value: 's1' }))
  on('clock.sleep', (opts.sleep ?? (() => new Promise(() => {}))) as never)
  on('http.fetch', (() => { calls.jev++; return reply() }) as never)
  on('fs.read', (_, e) => {
    const [path] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    const v = files.get(path!)
    if (v === undefined) throw new Error('missing')
    return { value: v }
  })
  on('fs.write', (_, e) => {
    const [path, text] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    files.set(path!, text ?? '')
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  const rows = () => {
    const h = [...files].find(([k]) => k.endsWith('.verdicts.jsonl'))?.[1]
    return h ? h.trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : []
  }
  return { calls, statuses, rows, tick: () => new Promise(r => setTimeout(r, 0)) }
}

test('a resume note Chatdeck types runs like an untyped turn, without a Jev call', { options: { builtinStatus: true } }, async ($, on) => {
  const h = harness($, on, jevScore(4, 0.9))
  await $.prompt.submit(typed('Herdr restarted and you were resumed in this conversation. Your lead is now t2x. Carry on where you left off.'))
  await $.prompt.submit(typed('<team-fyi>For your information, no reply needed:\n- from lead: thanks</team-fyi>\n\nHerdr restarted and the team was resumed. You are the lead again.'))
  await h.tick()
  expect(h.calls.jev).toBe(0)
  expect(h.rows().map(r => [r.cause, r.note, r.effort])).toEqual([['system', 'skipped: automatic', 'medium'], ['system', 'skipped: automatic', 'medium']])
})

test('automatic team messages skip Jev: watchdog nudge, system message, held FYIs; the log says why', async ($, on) => {
  const h = harness($, on, jevScore(4, 0.9))
  const nudge = '<team-message from="watchdog">Still working on T95? Reply with progress or say you are blocked.</team-message>'
  await $.prompt.submit(typed(nudge))
  await $.prompt.submit(typed('<pasted_content id="x"><team-message from="watchdog">think hard: no, that\'s wrong, still broken</team-message></pasted_content>'))
  await $.prompt.submit(typed('You were stopped and are resumed now, in your own conversation and your own worktree (/w). Look at "team task show".'))
  await $.prompt.submit(typed('Chatdeck restarted you in this same conversation to pick up updated plugins. Nothing else changed: carry on where you left off.'))
  await $.prompt.submit(typed('Your usage limit has reset. Carry on where you left off.'))
  await $.prompt.submit(typed('Your last turn ended on an API error. Carry on where you left off.'))
  await $.prompt.submit(typed('<team-fyi>For your information, no reply needed:\n- from lead: thanks</team-fyi>'))
  await h.tick()
  expect(h.calls.jev).toBe(0)
  const rows = h.rows()
  expect(rows.map(r => r.cause)).toEqual(['watchdog', 'watchdog', 'system', 'system', 'system', 'system', 'system'])
  expect(rows.every(r => r.note === 'skipped: automatic' && r.jevMs === undefined && r.jevTokens === undefined)).toBe(true)
})

test('loose text is not a marker: a person writing "watchdog" or a teammate\'s message still goes to Jev', async ($, on) => {
  const h = harness($, on, jevScore(3, 0.9))
  await $.prompt.submit(typed('the watchdog nudge fired again, <team-message from="watchdog"> is what it says'))
  await $.prompt.submit(typed('<team-message from="frugal-jev">Done with T95, please review the diff</team-message>'))
  // A held-report batch is members' own reports joined: the lead must judge it.
  await $.prompt.submit(typed('<team-message from="a">T1 done</team-message>\n<team-message from="b">T2 done</team-message>'))
  await h.tick()
  expect(h.calls.jev).toBe(3)
  expect(h.rows().map(r => [r.cause, r.source, r.effort])).toEqual([['person', 'jev', 'xhigh'], ['member', 'jev', 'xhigh'], ['member', 'jev', 'xhigh']])
})

test('verdict log: a Jev verdict carries wake cause, Jev input tokens and latency', async ($, on) => {
  const h = harness($, on, jevScore(1.2, 0.83))
  await $.prompt.submit(typed('add a cache to the users endpoint'))
  await h.tick()
  const [row] = h.rows()
  expect(row!.cause).toBe('person')
  expect(row!.jevTokens).toBe(150)
  expect(typeof row!.jevMs).toBe('number')
  expect(row!.jevMs as number).toBeGreaterThanOrEqual(0)
})

test('abstain path: a Jev timeout, an HTTP error and bad JSON each fall back to the default and are logged', async ($, on) => {
  let mode: 'timeout' | 'http' | 'json' = 'timeout'
  const h = harness($, on, () => {
    if (mode === 'http') return { value: { status: 503, ok: false, headers: {}, text: '' } }
    if (mode === 'json') return { value: { status: 200, ok: true, headers: {}, text: 'not json' } }
    return new Promise(() => {})
  }, { sleep: () => ({ value: undefined }) })
  await $.prompt.submit(typed('refactor the billing module'))
  mode = 'http'
  await $.prompt.submit(typed('now the invoices'))
  mode = 'json'
  await $.prompt.submit(typed('and the receipts'))
  await h.tick()
  const rows = h.rows()
  expect(rows.map(r => [r.source, r.note, r.effort, r.cause])).toEqual([
    ['default', 'timeout', undefined, 'person'],
    ['default', 'HTTP 503', undefined, 'person'],
    ['default', 'bad JSON', undefined, 'person'],
  ])
  expect(rows.every(r => typeof r.jevMs === 'number')).toBe(true)
  expect(rows.every(r => r.jevTokens === undefined)).toBe(true)
})

const stat = async ($: { command: { run: (a: never) => Promise<unknown> } }) =>
  String(((await $.command.run({ command: 'frugal', args: 'stats', origin: { kind: 'composer' } } as never)) as { text?: string }).text)

test('a verdict applies only to the turn of its own prompt', async ($, on) => {
  on('ui.status', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'frugal' } }))
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', jevScore(4, 0.9))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.prompt.submit(typed('design the sync protocol'))
  // A notification turn with other text gets nothing.
  await $.turn.start({ text: '', turnId: 'n1' } as never)
  await $.turn.complete({ turnId: 'n1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
  const out = await stat($)
  expect(out).toContain('Prompts sent to Jev: 1')
  expect(out).toContain("turns whose effort it changed: 0")
})

test('a hung Jev request times out instead of blocking the prompt', { options: { builtinStatus: true } }, async ($, on) => {
  const statuses: string[] = []
  on('ui.status', (_, e) => { statuses.push(String(e.text)); return { value: undefined } })
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => ({ value: undefined }))
  on('http.fetch', () => new Promise(() => {}))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('anything'))
  expect(statuses.at(-1)).toBe('effort default [timeout]')
})

test('built-in status is off by default', async ($, on) => {
  const statuses: (string | undefined)[] = []
  on('ui.status', (_, e) => { statuses.push(e.text); return { value: undefined } })
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', jevScore(0.1, 0.9))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('rename a variable'))
  expect(statuses.length > 0).toBe(true)
  expect(statuses.every(x => x === undefined)).toBe(true)
})


// --- helpers for turns and steps -------------------------------------------

const MAIN_MODEL = 'claude-opus-5-5'

/** Records the effort each model request went out with, per loop. */
function recordSteps(on: On) {
  const sent: { agentId?: string; effort: unknown }[] = []
  on('turn.step', async function* (_, e) {
    sent.push({ agentId: e.agentId, effort: e.effort })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  return sent
}

type Eng = Engine

async function runTurn($: Eng, turnId: string, text: string, engineEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' = 'high') {
  await $.turn.start({ text, turnId } as never)
  const s = $.turn.step({ turnId, index: 0, model: MAIN_MODEL, effort: engineEffort, messageCount: 1 })
  for await (const _ of s) { /* drain */ }
  await s.result
  await $.turn.complete({ turnId, answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
}

const notification = (text: string) => ({ text, wait: false, origin: { kind: 'task-notification' } as const })

function jevAnswers(answers: Record<string, unknown>) {
  return () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ model: 'jev-1.14.0', answers, usage: { input_tokens: 100, output_tokens: 3 } }) } })
}

// --- 1. turns nobody typed ---------------------------------------------------

test('untyped turns: no Jev call, last effort capped at the ceiling', async ($, on) => {
  let calls = 0
  let reply = jevScore(0.1, 0.9)
  on('ui.status', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'frugal' } }))
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', () => { calls++; return reply() })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  const sent = recordSteps(on)

  await $.prompt.submit(typed('rename foo to bar'))
  await runTurn($, 't1', 'rename foo to bar')
  // A background task's notification: not judged, runs at the last level (low).
  await $.prompt.submit(notification('<task-notification>build finished</task-notification>'))
  await runTurn($, 't2', '<task-notification>build finished</task-notification>')
  expect(calls).toBe(1)
  // A hard prompt, then a continuation nobody typed: capped at medium.
  reply = jevScore(4, 0.9)
  await $.prompt.submit(typed('design the sync protocol'))
  await runTurn($, 't3', 'design the sync protocol')
  await runTurn($, 't4', '')
  expect(sent.map(s => s.effort)).toEqual(['low', 'low', 'max', 'medium'])
  expect(await stat($)).toContain('Turns nobody typed, capped at medium: 2')
})

test('untyped turns: "off" leaves them at the default', { options: { untypedEffort: 'off' } }, async ($, on) => {
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: undefined }))
  const sent = recordSteps(on)
  await runTurn($, 'c1', '')
  expect(sent.map(s => s.effort)).toEqual(['high'])
})

// --- 2. subagent effort ------------------------------------------------------

test('subagent effort: Jev sets model and effort in one call; main turns untouched', async ($, on) => {
  let calls = 0
  const models: (string | undefined)[] = []
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', () => {
    calls++
    return jevAnswers({
      pick: { type: 'choice', choice: 'haiku', probabilities: { haiku: 0.9 } },
      effort: { type: 'score', score: 0.2, confidence: 0.9 },
    })()
  })
  on('agent.spawn', (_, e) => { models.push(e.model); return { model: e.model ?? 'parent', agentId: 'a1' } })
  const sent = recordSteps(on)
  await $.agent.spawn({ ...SPAWN, subagentType: 'general-purpose', description: 'd', prompt: 'list the files' })
  const s = $.turn.step({ turnId: 'x1', index: 0, model: 'haiku', effort: 'high', messageCount: 1, agentId: 'a1' })
  for await (const _ of s) { /* drain */ }
  await runTurn($, 'm1', '')
  expect(calls).toBe(1)
  expect(models).toEqual(['haiku'])
  expect(sent[0]).toEqual({ agentId: 'a1', effort: 'low' })
  expect(await stat($)).toContain('effort set: low: 1')
})

test('subagent effort: an explicit model still gets an effort; no key: Explore falls back to low', async ($, on) => {
  let key: string | undefined = 'k'
  const models: (string | undefined)[] = []
  let n = 0
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: key }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', jevAnswers({ effort: { type: 'score', score: 3, confidence: 0.9 } }))
  on('agent.spawn', (_, e) => { models.push(e.model); return { model: e.model ?? 'parent', agentId: 'a' + ++n } })
  const sent = recordSteps(on)
  await $.agent.spawn({ ...SPAWN, subagentType: 'general-purpose', description: 'd', prompt: 'hard', model: 'opus' })
  key = undefined
  await $.agent.spawn({ ...SPAWN, subagentType: 'Explore', description: 'd', prompt: 'find x' })
  for (const agentId of ['a1', 'a2']) {
    const s = $.turn.step({ turnId: 'x' + agentId, index: 0, model: 'm', effort: 'high', messageCount: 1, agentId })
    for await (const _ of s) { /* drain */ }
  }
  expect(models).toEqual(['opus', 'haiku'])
  expect(sent.map(s => s.effort)).toEqual(['xhigh', 'low'])
})

// --- 3. raising effort after a correction -------------------------------------

test('a correction after a lowered turn raises the next one a level', { options: { builtinStatus: true } }, async ($, on) => {
  const statuses: string[] = []
  on('ui.status', (_, e) => { statuses.push(String(e.text)); return { value: undefined } })
  on('command.register', () => ({ value: { command: 'frugal' } }))
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', jevScore(0.1, 0.9)) // Jev keeps saying low
  on('prompt.submit', (_, e) => ({ text: e.text }))
  const sent = recordSteps(on)

  await $.prompt.submit(typed('fix the failing date test'))
  await runTurn($, 't1', 'fix the failing date test')
  await $.prompt.submit(typed("no, that's wrong, it still fails"))
  expect(statuses.at(-1)).toBe('effort medium ↑ [after correction]')
  await runTurn($, 't2', "no, that's wrong, it still fails")
  await $.prompt.submit(typed('still broken'))
  await runTurn($, 't3', 'still broken')
  // A non-correction goes back to Jev's verdict.
  await $.prompt.submit(typed('now rename the helper'))
  await runTurn($, 't4', 'now rename the helper')
  expect(sent.map(s => s.effort)).toEqual(['low', 'medium', 'high', 'low'])
  expect(await stat($)).toContain('Corrections after a lowered turn: 2 (next turn raised: 2)')
})

test('a correction after a turn frugal did not lower changes nothing', async ($, on) => {
  on('ui.status', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'frugal' } }))
  on('env.get', () => ({ value: 'k' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', jevScore(2, 0.9)) // high: the engine's own level
  on('prompt.submit', (_, e) => ({ text: e.text }))
  const sent = recordSteps(on)
  await $.prompt.submit(typed('debug the flaky upload'))
  await runTurn($, 't1', 'debug the flaky upload')
  await $.prompt.submit(typed("that didn't work"))
  await runTurn($, 't2', "that didn't work")
  expect(sent.map(s => s.effort)).toEqual(['high', 'high'])
  expect(await stat($)).toContain('Corrections after a lowered turn: 0')
})

// --- 7. trimming long tool output ----------------------------------------------

const toolRow = (tool: string, content: unknown, uuid = 'u1') => ({
  door: 'tool-result' as const,
  origin: { kind: 'tool' as const, tool },
  uuid,
  message: { type: 'user' as const, role: 'user' as const, content: [{ type: 'tool_result', tool_use_id: 'tu1', content }] },
})

/** The first block of a stored row, as the test reads it. */
const first = <T>(r: unknown) => (r as { message: { content: T[] } }).message.content[0]!

const bigOutput = Array.from({ length: 3000 }, (_, i) => 'line ' + i + ' of the build log').join('\n')

test('long tool output keeps its start and end; the full text goes to a file', async ($, on) => {
  const writes: unknown[] = []
  on('ui.status', () => ({ value: undefined }))
  on('env.get', (_, e) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:\\Users\\me' : undefined }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', (_, e) => { writes.push(e); return { value: undefined } })
  const r = await $.session.append(toolRow('Bash', bigOutput) as never)
  const block = first<{ content: string }>(r)
  expect(block.content.length < 12000).toBe(true)
  expect(block.content.startsWith('line 0 of the build log\n')).toBe(true)
  expect(block.content.endsWith('line 2999 of the build log')).toBe(true)
  expect(block.content).toContain('C:/Users/me/.claude/frugal/output/s1/u1-0.txt')
  expect(JSON.stringify(writes)).toContain('line 1500 of the build log')
})

test('trimming: text blocks inside a result, other tools and short output', async ($, on) => {
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'C:/home' }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', () => ({ value: undefined }))
  const mcp = await $.session.append(toolRow('mcp__docs__fetch', [{ type: 'text', text: bigOutput }], 'u2') as never)
  const inner = first<{ content: { text: string }[] }>(mcp).content[0]!.text
  expect(inner).toContain('[frugal:')
  const read = await $.session.append(toolRow('Read', bigOutput, 'u3') as never)
  expect(first<{ content: string }>(read).content).toBe(bigOutput)
  const poll = await $.session.append(toolRow('Poll', bigOutput, 'u5') as never)
  expect(first<{ content: string }>(poll).content).toContain('[frugal:')
  const small = await $.session.append(toolRow('Bash', 'ok', 'u4') as never)
  expect(first<{ content: string }>(small).content).toBe('ok')
})

test('trimming: a failed write keeps the output whole', async ($, on) => {
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'C:/home' }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', () => { throw new Error('disk full') })
  const r = await $.session.append(toolRow('Bash', bigOutput) as never)
  expect(first<{ content: string }>(r).content).toBe(bigOutput)
})

test('status mirror: a JSON file with the status, verdict and stats sits next to the text file', async ($, on) => {
  const writes: { path: string; text: string }[] = []
  on('ui.status', () => ({ value: undefined }))
  on('env.get', (_, e) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:\\Users\\me' : undefined }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', (_, e) => {
    const [path, text] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    writes.push({ path: path!, text: text ?? '' })
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('rename a variable'))
  await new Promise(r => setTimeout(r, 0))
  const txt = writes.findLast(w => w.path.replace(/\\/g, '/') === 'C:/Users/me/.claude/frugal/status/s1.txt')
  const json = writes.findLast(w => w.path.replace(/\\/g, '/') === 'C:/Users/me/.claude/frugal/status/s1.json')
  expect(txt !== undefined).toBe(true)
  expect(json !== undefined).toBe(true)
  const f = JSON.parse(json!.text)
  expect(f.v).toBe(1)
  expect(f.session).toBe('s1')
  expect(f.off).toBe(false)
  expect(f.status).toBe(txt!.text)
  expect(typeof f.stats.judged).toBe('number')
  expect(typeof f.jevCostUsd).toBe('number')
})

test('verdict history: each typed prompt appends its effort and confidence for the chat view', async ($, on) => {
  const files = new Map<string, string>()
  const norm = (p: string) => p.replace(/\\/g, '/')
  on('ui.status', () => ({ value: undefined }))
  on('env.get', (_, e) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:/Users/me' : 'k' }))
  on('session.id', () => ({ value: 's1' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', jevScore(1.2, 0.83))
  on('fs.read', (_, e) => {
    const [path] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    const v = files.get(norm(path!))
    if (v === undefined) throw new Error('missing')
    return { value: v }
  })
  on('fs.write', (_, e) => {
    const [path, text] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    files.set(norm(path!), text ?? '')
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('add a cache to the users endpoint'))
  await new Promise(r => setTimeout(r, 0))
  await $.prompt.submit(typed('now write tests for it'))
  await new Promise(r => setTimeout(r, 0))
  const hist = files.get('C:/Users/me/.claude/frugal/status/s1.verdicts.jsonl')
  expect(hist !== undefined).toBe(true)
  const rows = hist!.trim().split('\n').map(l => JSON.parse(l))
  expect(rows.length).toBe(2)
  expect(rows[0].text).toBe('add a cache to the users endpoint')
  expect(rows[0].effort).toBe('medium')
  expect(rows[0].confidence).toBe(0.83)
})

test('verdict history: each verdict keeps Jev\'s split by level and how it became a level', async ($, on) => {
  const files = new Map<string, string>()
  const norm = (p: string) => p.replace(/\\/g, '/')
  // Found by its ending, so the home folder's form (C:/… or /…) doesn't matter on any platform.
  const history = () => [...files].find(([k]) => k.endsWith('/.claude/frugal/status/s1.verdicts.jsonl'))?.[1]
  let reply = jevScore(1.1, 0.9, { 0: 0.02, 1: 0.85, 2: 0.1, 3: 0.02, 4: 0.01 })
  on('ui.status', () => ({ value: undefined }))
  on('env.get', (_, e) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:/Users/me' : 'k' }))
  on('session.id', () => ({ value: 's1' }))
  on('clock.sleep', () => new Promise(() => {}))
  on('http.fetch', () => reply())
  on('fs.read', (_, e) => {
    const [path] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    const v = files.get(norm(path!))
    if (v === undefined) throw new Error('missing')
    return { value: v }
  })
  on('fs.write', (_, e) => {
    const [path, text] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    files.set(norm(path!), text ?? '')
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('add a cache to the users endpoint'))
  await new Promise(r => setTimeout(r, 0))
  // Unsure, but xhigh and max together clear the floor: the higher of the pair.
  reply = jevScore(3.16, 0.32, { 0: 0.01, 1: 0.04, 2: 0.13, 3: 0.4, 4: 0.42 })
  await $.prompt.submit(typed('survey every action that writes state under the impersonated user'))
  await new Promise(r => setTimeout(r, 0))
  // Spread wide: falls back, and the split still says why.
  reply = jevScore(2.0, 0.25, { 0: 0.2, 1: 0.2, 2: 0.2, 3: 0.2, 4: 0.2 })
  await $.prompt.submit(typed('something vague'))
  await new Promise(r => setTimeout(r, 0))
  const hist = history()
  expect(hist !== undefined).toBe(true)
  const rows = hist!.trim().split('\n').map(l => JSON.parse(l))
  expect(rows.length).toBe(3)
  expect(rows[0].rule).toBe('rounded')
  expect(rows[0].split).toEqual({ low: 0.02, medium: 0.85, high: 0.1, xhigh: 0.02, max: 0.01 })
  expect(rows[1].effort).toBe('max')
  expect(rows[1].rule).toBe('pair')
  expect(rows[1].split.xhigh).toBe(0.4)
  expect(rows[1].split.max).toBe(0.42)
  expect(rows[2].source).toBe('default')
  expect(rows[2].effort).toBe(undefined)
  expect(rows[2].rule).toBe(undefined)
  expect(rows[2].split.medium).toBe(0.2)
})

// ---- New topic and compaction ----

/** Jev's answer with an effort score and, when asked, a topic choice. */
function jevTopic(topic: 'same' | 'new', bodies: string[] = []) {
  return (_: unknown, e: unknown) => {
    bodies.push(JSON.stringify(e))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({
      model: 'jev-1.14.0',
      answers: {
        pick: { type: 'score', score: 1, confidence: 0.9, legend: {}, probabilities: {} },
        topic: { type: 'choice', choice: topic, confidence: 0.9, probabilities: { [topic]: 0.9 } },
      },
      usage: { input_tokens: 150, output_tokens: 3 },
    }) } }
  }
}

/** Answers Frugal's AskUserQuestion dialog with `label`, and counts the dialogs. */
/** Answers a dialog, if the engine routes one through tool.call: counts the dialogs. */
function answerAsk(on: On, label: string, asked: string[]) {
  on('tool.call', (_, e) => {
    const q = (e.input as { questions: { question: string }[] }).questions[0]!.question
    asked.push(q)
    return { result: { questions: (e.input as { questions: unknown[] }).questions, answers: { [q]: label } } } as never
  })
}

const usageOf = (tokens: number) => () => ({ value: { startedAt: 0, context: { tokens, window: 1000000 }, rateLimits: [] } })

// The dialog itself ($.ui.ask) and a real compaction are checked in a live session: the test engine has neither.
test('no topic question in a short conversation, for the same topic, or in a team member', async ($, on) => {
  const asked: string[] = [], bodies: string[] = []
  let tokens = 50000
  let topic: 'same' | 'new' = 'new'
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'k' }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', () => ({ value: undefined }))
  on('clock.sleep', () => new Promise(() => {}))
  on('session.usage', () => usageOf(tokens)())
  on('http.fetch', (x, e) => jevTopic(topic, bodies)(x, e))
  answerAsk(on as On, 'Send as is', asked)
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.prompt.submit(typed('short conversation, new topic'))
  expect(bodies.at(-1)).not.toContain('A developer is in a long conversation')
  tokens = 300000; topic = 'same'
  await $.prompt.submit(typed('keep going on the same thing'))
  expect(bodies.at(-1)).toContain('A developer is in a long conversation')
  topic = 'new'
  const before = bodies.length
  await $.prompt.submit(typed('<team-message from="lead">T5 is yours</team-message>'))
  await $.prompt.submit(typed('a new topic from the person in a team member'))
  // A team member's session: Jev still judges effort, but is never asked about the topic.
  expect(bodies.slice(before).some(b => b.includes('A developer is in a long conversation'))).toBe(false)
  expect(asked.length).toBe(0)
})

test('a team member\'s compaction keeps its task, branch and requests', async ($, on) => {
  const seen: (string | undefined)[] = []
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'C:/home' }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', () => ({ value: undefined }))
  on('session.compact', (_, e) => { seen.push(e.instructions); return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] } })
  const team = [{ role: 'user', text: '<team-message from="lead">Take T4.</team-message>', toolUses: [] }, { role: 'assistant', text: 'On it.', toolUses: [] }]
  await $.session.compact({ messages: team } as never)
  expect(seen[0]).toContain('Chatdeck team member')
  const plain = [{ role: 'user', text: 'Fix the login bug.', toolUses: [] }, { role: 'assistant', text: 'Done.', toolUses: [] }]
  await $.session.compact({ messages: plain } as never)
  expect(seen[1]).not.toContain('Chatdeck team member')
})

test('every compaction saves a handoff file and tells the summary what to keep', async ($, on) => {
  const files = new Map<string, string>(), seen: (string | undefined)[] = []
  on('ui.status', () => ({ value: undefined }))
  on('env.get', (_, e) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:/Users/me' : 'k' }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', (_, e) => {
    const [path, text] = Object.values(e as Record<string, unknown>).filter((x): x is string => typeof x === 'string')
    files.set(path!.replace(/\\/g, '/'), text ?? '')
    return { value: undefined }
  })
  on('session.compact', (_, e) => { seen.push(e.instructions); return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] } })
  // The messages come from core in a real compaction; here the test hands them in.
  const messages = [
    { role: 'user', text: 'Use pnpm, never npm. Fix the login bug.', toolUses: [] },
    { role: 'assistant', text: 'Fixed in https://github.com/me/app/pull/12', toolUses: [{ tool_use_id: 'a', tool: 'Edit', input: { file_path: 'src/login.ts' } }, { tool_use_id: 'b', tool: 'REPL', input: { code: "await edit('src/auth.ts', 'a', 'b')" } }] },
    { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'a', text: 'ok' }] },
  ]
  await $.session.compact({ instructions: 'Keep: your board task.', messages } as never)
  expect(seen[0]).toContain('Keep: your board task.')
  expect(seen[0]).toContain("Frugal's notes for this summary")
  const handoff = [...files.entries()].find(([p]) => p.includes('/.claude/frugal/handoff/s1-'))
  expect(handoff).toBeDefined()
  expect(seen[0]).toContain(handoff![0])
  expect(seen[0]).toContain('src/login.ts, src/auth.ts')
  expect(handoff![1]).toContain('Use pnpm, never npm. Fix the login bug.')
  expect(handoff![1]).toContain('https://github.com/me/app/pull/12')
})

// ---- Calibration report (bin/calibrate.mjs): offline, read-only ----

import { memberOf, taskSpans, joinVerdicts, splitByDate, rate, judge, report } from '../bin/calibrate-core.mjs'

const H = (t: string, by: string, what: string) => ({ t, by, what })
const BOARD = [
  { id: 'T1', history: [H('2026-12-01T10:00:00Z', 'lead', 'added'), H('2026-12-01T10:05:00Z', 'ann', 'taken'), H('2026-12-01T11:00:00Z', 'ann', 'done: ok')] },
  // done, then taken again: sent back
  { id: 'T2', history: [H('2026-12-02T10:05:00Z', 'ann', 'taken'), H('2026-12-02T11:00:00Z', 'ann', 'done: first try'), H('2026-12-02T12:00:00Z', 'lead', 'moved to doing'), H('2026-12-02T12:05:00Z', 'ann', 'taken'), H('2026-12-02T13:00:00Z', 'ann', 'done: second try')] },
  // marked installed by mistake: reworked
  { id: 'T3', history: [H('2026-12-03T10:05:00Z', 'bob', 'taken'), H('2026-12-03T11:00:00Z', 'bob', 'done: x'), H('2026-12-03T12:00:00Z', 'lead', 'was marked installed by mistake: removed again')] },
  { id: 'T4', history: [H('2026-12-04T10:05:00Z', 'bob', 'taken')] },
]
const brief = (name: string) => ({ t: '2026-12-01T09:00:00Z', text: `You are "${name}", an implementer on the team "Chatdeck" (team id chatdeck)`, source: 'default' })
const vrow = (t: string, effort: string, confidence: number, extra: object = {}) => ({ t, text: 'x', source: 'jev', effort, score: 1, confidence, ...extra })

test('calibration: the member comes from the team brief; board history gives attempts and rework', async () => {
  expect(memberOf([vrow('2026-12-01T09:00:00Z', 'low', 1), brief('ann')])).toBe('ann')
  expect(memberOf([vrow('2026-12-01T09:00:00Z', 'low', 1)])).toBe(undefined)
  const spans = taskSpans(BOARD)
  const by = (id: string) => spans.filter((s: { task: string }) => s.task === id)
  expect(by('T1').map((s: { reworked: boolean }) => s.reworked)).toEqual([false])
  expect(by('T2').length).toBe(2)
  expect(by('T2').every((s: { reworked: boolean }) => s.reworked)).toBe(true)
  expect(by('T3')[0].reworked).toBe(true)
  expect(by('T4')[0].to).toBe(Infinity)
})

test('calibration: a verdict joins the one task its member held at that moment; the rest are counted, not guessed', async () => {
  const sessions = [
    { id: 'a', member: 'ann', rows: [brief('ann'), vrow('2026-12-01T10:30:00Z', 'low', 0.9), vrow('2026-12-02T10:30:00Z', 'high', 0.8), vrow('2026-12-01T20:00:00Z', 'low', 0.9), { t: '2026-12-01T10:40:00Z', source: 'inherited', effort: 'low' }] },
    { id: 'b', member: undefined, rows: [vrow('2026-12-01T10:30:00Z', 'low', 0.9)] },
  ]
  const j = joinVerdicts(sessions, taskSpans(BOARD))
  expect(j.rows.map((r: { task: string; reworked: boolean }) => [r.task, r.reworked])).toEqual([['T1', false], ['T2', true]])
  expect(j.noTask).toBe(1) // 20:00 on Dec 1: ann held nothing
  expect(j.noMember).toBe(1)
})

test('calibration: the held-out part is the newest by date, and a rate counts each task once', async () => {
  const rows = [5, 1, 3, 2, 4, 6, 8, 7, 10, 9].map(d => ({ at: d, task: 'T' + d, reworked: false }))
  const { train, test: held } = splitByDate(rows, 0.3)
  expect(train.map((r: { at: number }) => r.at)).toEqual([1, 2, 3, 4, 5, 6, 7])
  expect(held.map((r: { at: number }) => r.at)).toEqual([8, 9, 10])
  expect(rate([{ task: 'T1', reworked: true }, { task: 'T1', reworked: true }, { task: 'T2', reworked: false }])).toMatchObject({ rows: 3, tasks: 2, reworked: 1, rate: 0.5 })
})

test('calibration: a threshold is only called with enough tasks in both parts, and the parts must agree', async () => {
  const g = (tasks: number, reworked: number) => ({ rows: tasks, tasks, reworked, rate: tasks ? reworked / tasks : undefined })
  const part = (acc: ReturnType<typeof g>, abs: ReturnType<typeof g>) => ({ accepted: acc, abstained: abs })
  expect(judge({ train: part(g(20, 2), g(3, 1)), 'held-out': part(g(20, 2), g(20, 6)) }, 15).call).toBe('not enough data')
  expect(judge({ train: part(g(20, 2), g(20, 8)), 'held-out': part(g(20, 2), g(20, 6)) }, 15).call).toBe('looks right')
  expect(judge({ train: part(g(20, 8), g(20, 2)), 'held-out': part(g(20, 6), g(20, 2)) }, 15).call).toBe('looks too strict')
  expect(judge({ train: part(g(20, 2), g(20, 8)), 'held-out': part(g(20, 6), g(20, 2)) }, 15).call).toBe('no evidence either way')
})
