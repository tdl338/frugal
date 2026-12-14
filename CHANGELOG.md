# Changelog

## 0.6.0

- **Automatic messages skip Jev.** A message Chatdeck sends on its own (a watchdog nudge, held FYIs, the plain-text resume, restart, usage-reset and API-error carry-on notes) is recognised by its markup, not its wording, and runs at the last prompt's effort under the untyped-turn ceiling with no Jev call. It is logged as `skipped: automatic`, and it leaves the status line's verdict and the "ok" inheritance alone. A teammate's `<team-message>`, including a held-report batch, still goes to Jev.
- **Richer verdict log.** Each row in `<session>.verdicts.jsonl` gains `cause` (`person`, `member`, `watchdog`, `system`) and, when Jev was called, `jevTokens` and `jevMs` (a timeout or error keeps `jevMs`). That is enough to compare what each verdict cost against what it saved, and to check verdicts against outcomes later.
- **Calibration report.** `node frugal/bin/calibrate.mjs` joins the verdict logs of Chatdeck team members with the team board (a task taken again after it was done, or marked installed by mistake, counts as rework), splits by date into older and held-out newer verdicts, and says whether `minScoreConfidence` 0.5 and the 0.6 probability floor look right, or that there is not enough data. It only prints.

## 0.5.3

- **Each verdict keeps Jev's split.** A row in `<session>.verdicts.jsonl` (and the status file's verdict) now carries `split`, Jev's probability for each level, and `rule`: `rounded` for a confident score, or `pair` when Jev was unsure and frugal took the higher of the two neighbouring levels that together cleared the probability floor. Unsure verdicts that fell back keep their split too. Before, a turn judged `max` at confidence 0.32 couldn't be explained afterwards: the split that decided it was thrown away.

## 0.5.0

- **New topic, smaller context.** When a prompt you type starts a new topic in a conversation of 100,000 tokens or more, frugal asks whether to compact once that reply is done. The topic is judged in the same Jev request as the effort, so it costs no extra call. Setting: `topicCompactTokens` (0 turns it off).
- **Smarter compaction.** Every compaction of the main conversation first saves a handoff file (your messages in full, the files changed, the links named, the last answer) and tells the summary what to keep and where that file is. Setting: `smartCompact`.

## 0.4.5

- The note Chatdeck types when it resumes or reloads a team member ("Herdr restarted and you were resumed…") no longer goes to Jev. It only says "carry on", so it runs like a turn nobody typed: at the last prompt's effort, capped by the untyped-turn ceiling. Jev was unsure about 42% of these, which left them at the session's launch effort.

## 0.4.4

- First public version, installable from the `frugal` marketplace.
- Features: effort judge, subagent routing and effort, untyped-turn ceiling, raising effort after a correction, tool output trimming, `/frugal stats`, and per-session status files for status lines.
