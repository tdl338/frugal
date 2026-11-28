#!/usr/bin/env node
// Prints frugal's status for the Claude Code session whose statusline JSON
// arrives on stdin. Used by ccstatusline's Custom Command widget:
//   node ~/.claude/plugins/marketplaces/frugal/frugal/bin/statusline.mjs
// Prints nothing (and exits 0) when there is no status for the session.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

let input = ''
try { input = readFileSync(0, 'utf8') } catch {}
let id
try { id = JSON.parse(input).session_id } catch {}
if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) process.exit(0)

let text = ''
try { text = readFileSync(join(homedir(), '.claude', 'frugal', 'status', id + '.txt'), 'utf8').trim() } catch {}
if (text) process.stdout.write('frugal ' + text)
