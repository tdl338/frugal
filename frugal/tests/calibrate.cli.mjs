// Run with: node --test frugal/tests/calibrate.cli.mjs (the plugin runner can't import node modules)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const H = (t, by, what) => ({ t, by, what })
const BOARD = [
  { id: 'T1', history: [H('2026-12-01T10:05:00Z', 'ann', 'taken'), H('2026-12-01T11:00:00Z', 'ann', 'done: ok')] },
  { id: 'T2', history: [H('2026-12-02T10:05:00Z', 'ann', 'taken'), H('2026-12-02T11:00:00Z', 'ann', 'done: a'), H('2026-12-02T12:05:00Z', 'ann', 'taken'), H('2026-12-02T13:00:00Z', 'ann', 'done: b')] },
]
const brief = { t: '2026-12-01T09:00:00Z', text: 'You are "ann", an implementer on the team "Chatdeck" (team id chatdeck)', source: 'default' }
const v = (t, effort, confidence, extra = {}) => ({ t, text: 'x', source: 'jev', effort, score: 1, confidence, ...extra })

test('the report says "not enough data" on a thin log and changes no file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'frugal-cal-'))
  const status = join(dir, 'status'), team = join(dir, 'team')
  mkdirSync(status); mkdirSync(team)
  writeFileSync(join(status, 'a.verdicts.jsonl'), [brief, v('2026-12-01T10:30:00Z', 'low', 0.9), v('2026-12-02T10:30:00Z', 'high', 0.3, { rule: 'pair' })].map(r => JSON.stringify(r)).join('\n') + '\n')
  writeFileSync(join(team, 'board.json'), JSON.stringify({ tasks: BOARD }))
  const snap = () => [status, team].flatMap(d => readdirSync(d).map(f => f + ':' + statSync(join(d, f)).mtimeMs + ':' + readFileSync(join(d, f), 'utf8')))
  const before = snap()
  const script = new URL('../bin/calibrate.mjs', import.meta.url).pathname
  const out = execFileSync('node', [script, '--status', status, '--team', team], { encoding: 'utf8' })
  assert.match(out, /Verdicts joined to a task: 2 \(2 tasks, 1 reworked\)/)
  assert.match(out, /Verdict on the current settings: MIN_CONF 0\.5: not enough data\. MIN_P 0\.6: not enough data\./)
  assert.match(out, /changes no setting/)
  assert.deepEqual(snap(), before)
  const json = JSON.parse(execFileSync('node', [script, '--status', status, '--team', team, '--json'], { encoding: 'utf8' }))
  assert.equal(json.thresholds['MIN_CONF@0.5'].call, 'not enough data')
})
