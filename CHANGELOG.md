# Changelog

## 0.4.5

- The note Chatdeck types when it resumes or reloads a team member ("Herdr restarted and you were resumed…") no longer goes to Jev. It only says "carry on", so it runs like a turn nobody typed: at the last prompt's effort, capped by the untyped-turn ceiling. Jev was unsure about 42% of these, which left them at the session's launch effort.

## 0.4.4

- First public version, installable from the `frugal` marketplace.
- Features: effort judge, subagent routing and effort, untyped-turn ceiling, raising effort after a correction, tool output trimming, `/frugal stats`, and per-session status files for status lines.
