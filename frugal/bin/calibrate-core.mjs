// Pure logic of the calibration report (no file access): see calibrate.mjs, which reads the files and prints.
// Calibration report: does frugal's effort verdict line up with how the work turned out?
// Joins <session>.verdicts.jsonl rows (a Chatdeck team member's session) with the team's board
// (rework: a task taken again after it was done, or marked installed by mistake), then compares
// accepted and abstained verdicts on an older part of the log and a held-out newer part.
// Read-only: it prints a report and changes no file and no setting.
//
//   node calibrate.mjs [--status <dir>] [--team <dir>] [--holdout 0.3] [--min-tasks 15] [--json]
//
// Not causal: rework is per task, a task's verdicts share one outcome, and effort is not the only thing that
// sends work back. Treat a difference as a lead to check, not a measured effect.

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
export const CURRENT = { minProbability: 0.6, minConfidence: 0.5 }
const ms = t => Date.parse(t)

/** The member a verdict file belongs to, from the team brief that opens it; undefined for any other session. */
export function memberOf(rows) {
  for (const r of rows) {
    const m = /^You are "([^"\n]+)", an? [\w-]+ on the team "/.exec(r.text ?? '')
    if (m) return m[1]
  }
  return undefined
}

/** Task attempts from board history: each is a span [from, to) one member held it, and whether the task was reworked. */
export function taskSpans(tasks) {
  const out = []
  for (const t of tasks) {
    const h = [...(t.history ?? [])].sort((a, b) => ms(a.t) - ms(b.t))
    let firstDone = -1
    h.forEach((e, i) => { if (firstDone < 0 && /^done\b/.test(e.what)) firstDone = i })
    const reworked = h.some((e, i) => /was marked installed by mistake|^not installed/.test(e.what))
      || (firstDone >= 0 && h.some((e, i) => i > firstDone && (/^taken\b/.test(e.what) || /^moved to doing\b/.test(e.what) || /^done\b/.test(e.what))))
    let open
    for (const e of h) {
      if (/^taken\b/.test(e.what)) { if (!open) open = { member: e.by, from: ms(e.t) } }
      else if (/^done\b/.test(e.what) && open) { out.push({ task: t.id, member: open.member, from: open.from, to: ms(e.t), reworked }); open = undefined }
    }
    if (open) out.push({ task: t.id, member: open.member, from: open.from, to: Infinity, reworked })
  }
  return out
}

/** Verdicts (with a level, from Jev) matched to the one task their member held at that moment. */
export function joinVerdicts(sessions, spans) {
  const rows = []
  let ambiguous = 0, noTask = 0, noMember = 0
  for (const s of sessions) {
    if (!s.member) { noMember += s.rows.length; continue }
    for (const r of s.rows) {
      if (r.source !== 'jev' && !(r.source === 'default' && r.split)) continue
      const at = ms(r.t)
      const hit = spans.filter(p => p.member === s.member && at >= p.from && at < p.to)
      if (hit.length === 0) { noTask++; continue }
      if (new Set(hit.map(p => p.task)).size > 1) { ambiguous++; continue }
      const p = hit[0]
      const sp = r.split ? Math.max(...Object.values(r.split)) : undefined
      rows.push({ at, task: p.task, reworked: p.reworked, effort: r.effort, confidence: r.confidence, abstained: r.source === 'default', maxP: sp, rule: r.rule })
    }
  }
  return { rows, ambiguous, noTask, noMember }
}

/** Oldest rows train, the newest `holdout` share (by date, never shuffled) is held out. */
export function splitByDate(rows, holdout) {
  const sorted = [...rows].sort((a, b) => a.at - b.at)
  const cut = Math.floor(sorted.length * (1 - holdout))
  return { train: sorted.slice(0, cut), test: sorted.slice(cut), cutAt: sorted[cut]?.at }
}

/** Rework rate by distinct task (a task's verdicts share one outcome, so rows would overcount). */
export function rate(rows) {
  const tasks = new Map()
  for (const r of rows) tasks.set(r.task, r.reworked)
  const n = tasks.size
  const bad = [...tasks.values()].filter(Boolean).length
  return { rows: rows.length, tasks: n, reworked: bad, rate: n ? bad / n : undefined }
}

const pct = x => (x === undefined ? '  n/a' : (100 * x).toFixed(0).padStart(4) + '%')
const cell = g => `${String(g.tasks).padStart(3)} tasks ${String(g.rows).padStart(4)} verdicts, rework ${g.reworked}/${g.tasks} ${pct(g.rate)}`

/** For a cut on `field` (accept when value >= cut), accepted vs abstained rework in one part of the data. */
function side(rows, field, cut) {
  const have = rows.filter(r => r[field] !== undefined)
  return { accepted: rate(have.filter(r => r[field] >= cut)), abstained: rate(have.filter(r => r[field] < cut)) }
}

/** The call on one threshold: only "looks right" when both parts agree and have enough tasks; otherwise says why not. */
export function judge(parts, minTasks) {
  for (const [name, p] of Object.entries(parts)) {
    if (p.accepted.tasks < minTasks || p.abstained.tasks < minTasks)
      return { call: 'not enough data', why: `${name}: ${p.accepted.tasks} accepted and ${p.abstained.tasks} abstained tasks, need ${minTasks} each` }
  }
  const diff = Object.values(parts).map(p => p.abstained.rate - p.accepted.rate)
  if (diff.every(d => d > 0.05)) return { call: 'looks right', why: 'abstained verdicts were reworked more often than accepted ones in both parts' }
  if (diff.every(d => d < -0.05)) return { call: 'looks too strict', why: 'abstained verdicts were reworked less often than accepted ones in both parts' }
  return { call: 'no evidence either way', why: 'the two parts disagree, or the gap is under 5 points' }
}

export function report({ rows, ambiguous, noTask, noMember }, { holdout = 0.3, minTasks = 15, cuts } = {}) {
  const { train, test, cutAt } = splitByDate(rows, holdout)
  const lines = []
  const out = s => lines.push(s)
  out(`Verdicts joined to a task: ${rows.length} (${rate(rows).tasks} tasks, ${rate(rows).reworked} reworked)`)
  out(`Left out: ${noMember} verdicts from sessions with no team brief, ${noTask} with no task open for that member, ${ambiguous} with two tasks open at once.`)
  out(`Split by date: ${train.length} older verdicts (train), ${test.length} newer (held out)${cutAt ? ', from ' + new Date(cutAt).toISOString().slice(0, 16) + 'Z' : ''}.`)
  out('')
  out('Rework by effort level (all joined verdicts):')
  for (const l of LEVELS) { const g = rate(rows.filter(r => r.effort === l && !r.abstained)); if (g.rows) out(`  ${l.padEnd(7)} ${cell(g)}`) }
  const result = { thresholds: {} }
  const sections = [
    ['confidence', 'minConfidence', 'MIN_CONF', cuts?.minConfidence ?? [0.3, 0.4, 0.5, 0.6, 0.7], 'a verdict at or above the cut is applied; below it falls back (or takes the "pair" rule)'],
    ['maxP', 'minProbability', 'MIN_P', cuts?.minProbability ?? [0.4, 0.5, 0.6, 0.7, 0.8], 'the top level\'s share of Jev\'s split; the pair rule needs two neighbouring levels to sum to the cut'],
  ]
  for (const [field, key, label, list, note] of sections) {
    out('')
    out(`${label} (current ${CURRENT[key]}): ${note}.`)
    out('  Only verdicts that carry the value can be placed: ' + (field === 'confidence'
      ? 'confidence is logged for applied verdicts and for pair verdicts, so cuts under the current one rest on pair rows only.'
      : 'the split is logged for applied and for fallback verdicts.'))
    for (const cut of list) {
      const parts = { train: side(train, field, cut), 'held-out': side(test, field, cut) }
      const j = judge(parts, minTasks)
      out(`  cut ${cut}${cut === CURRENT[key] ? ' (current)' : ''}`)
      for (const [name, p] of Object.entries(parts)) out(`    ${name.padEnd(8)} accepted ${cell(p.accepted)} | abstained ${cell(p.abstained)}`)
      out(`    -> ${j.call}: ${j.why}`)
      result.thresholds[`${label}@${cut}`] = j
    }
  }
  out('')
  const cur = result.thresholds[`MIN_CONF@${CURRENT.minConfidence}`], curP = result.thresholds[`MIN_P@${CURRENT.minProbability}`]
  out(`Verdict on the current settings: MIN_CONF ${CURRENT.minConfidence}: ${cur.call}. MIN_P ${CURRENT.minProbability}: ${curP.call}.`)
  out('This report changes no setting. Rework is per task and affected by much besides effort: use it to look closer, not to tune.')
  return { text: lines.join('\n'), result }
}

