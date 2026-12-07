# Changelog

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
