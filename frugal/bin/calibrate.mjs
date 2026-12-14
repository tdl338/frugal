#!/usr/bin/env node
// Calibration report: does frugal's effort verdict line up with how the work turned out?
// Joins <session>.verdicts.jsonl rows (a Chatdeck team member's session) with the team's board
// (rework: a task taken again after it was done, or marked installed by mistake), then compares
// accepted and abstained verdicts on an older part of the log and a held-out newer part.
// Read-only: it prints a report and writes no file and changes no setting.
//
//   node calibrate.mjs [--status <dir>] [--team <dir>] [--holdout 0.3] [--min-tasks 15] [--json]
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { joinVerdicts, memberOf, report, taskSpans } from './calibrate-core.mjs'

function load(statusDir) {
  const sessions = []
  for (const f of readdirSync(statusDir).filter(f => f.endsWith('.verdicts.jsonl'))) {
    const rows = []
    for (const l of readFileSync(join(statusDir, f), 'utf8').split('\n')) { if (l.trim()) try { rows.push(JSON.parse(l)) } catch {} }
    sessions.push({ id: f.replace('.verdicts.jsonl', ''), member: memberOf(rows), rows })
  }
  return sessions
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2)
  const opt = (k, d) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : d }
  const statusDir = opt('status', join(homedir(), '.claude/frugal/status'))
  const teamDir = opt('team', join(homedir(), '.config/herdr-app/chatdeck-data/teams/chatdeck'))
  const tasks = JSON.parse(readFileSync(join(teamDir, 'board.json'), 'utf8')).tasks
  const joined = joinVerdicts(load(statusDir), taskSpans(tasks))
  const { text, result } = report(joined, { holdout: Number(opt('holdout', 0.3)), minTasks: Number(opt('min-tasks', 15)) })
  console.log(a.includes('--json') ? JSON.stringify(result, null, 2) : text)
}
