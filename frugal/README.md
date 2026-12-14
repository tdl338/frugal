# frugal

Cuts Claude Code token spend in four ways:

1. **Effort judge.** Every prompt you type goes to TypeSafe's Jev decision model, which picks a reasoning effort (low → max) for that turn. Verdicts below the probability floor, a missing key, errors and timeouts all fall back to your normal effort. Short replies such as "ok" or "continue" keep the last level. Saying "ultrathink" or "think hard" leaves the choice to you.
   - **Turns nobody typed** (background task notifications, continuations) skip Jev and run at your last prompt's effort, capped at a ceiling (`medium` by default, or `off`).
   - **After a correction.** If you reply "no, that's wrong", "still broken" or "that didn't work" to a turn frugal lowered, the next turn runs at least one level above that turn.
2. **Subagent routing.** An Agent call that names no model gets one picked by Jev (haiku / sonnet / opus), or by a fixed fallback (Explore → haiku, others → sonnet). Plan agents, forks and explicit models are never changed. The main session's model is never switched, because that would throw away the prompt cache.
3. **Subagent effort.** The same Jev request also picks the subagent's reasoning effort, explicit models included. If Jev can't answer, Explore runs at low and other agents at the default.
4. **Tool output trimming.** A tool result over 12,000 characters (from Bash, PowerShell, Grep, Glob, REPL, Poll and MCP tools by default; a REPL script that runs past its first moments hands its output back through Poll) keeps its start and end. The middle is cut before the result is stored, so later turns don't pay for it either. The full text is saved under `~/.claude/frugal/output/<session>/` and the note in the result names the file. If that save fails, the output is kept whole.
5. **New topic, smaller context.** When a prompt you type starts a new topic and the conversation already holds 100,000 tokens or more (`topicCompactTokens`), the same Jev request says so, and frugal asks whether to compact once that reply is done. Every step re-reads the whole conversation, so the new work then starts small. "Not this session" stops asking. Team members' sessions are never asked (Chatdeck compacts them itself).
6. **Smarter compaction.** Before any compaction (yours, Claude Code's own, frugal's or Chatdeck's), frugal saves a handoff file in `~/.claude/frugal/handoff/`: your messages in full, the files the conversation changed, the links it named and the last answer. The summary is told to keep your standing instructions and decisions, open items and exact identifiers, to drop tool output, and to end with the handoff file's path so a detail can be read back instead of asked again. Turn it off with `smartCompact`. In a Chatdeck team member's conversation the notes also keep its board task, branch and worktree, and the requests it asked or owes.

## Install
In Claude Code (2.1.275 or later):

```
/plugin install frugal --marketplace tdl338/frugal
```

On older versions, add the marketplace first: `/plugin marketplace add tdl338/frugal`, then `/plugin install frugal@frugal`. Restart Claude Code to load it.

## Setup
Set `TYPESAFE_API_KEY` in your environment (or in `.claude/settings.json` under `"env"`). Without it, routing uses the fallback table and the effort judge stays idle.

**What leaves your machine:** with a key set, the first 8,000 characters of each prompt you type (with the last 3,000 of the reply it answers) and each subagent's type, description and task go to TypeSafe's API (`api.typesafe.ai`) to be judged. Without a key, nothing is sent. Everything else frugal writes stays under `~/.claude/frugal/`.

## Use
- Status shows through ccstatusline: add a Custom Command widget running `node ~/.claude/plugins/marketplaces/frugal/frugal/bin/statusline.mjs` (write out your home folder if your status line tool doesn't expand `~`). To show it in Claude Code's own status line as well, turn on **Built-in status** in `/config`.
- The status line shows the current verdict, e.g. `frugal: effort low (0.93) · 2 agents routed`.
- Each typed prompt's verdict (effort, score, confidence, Jev's probability for each level as `split`, whether the level was `rounded` or the higher of an unsure neighbouring `pair`, source, what woke the turn as `cause`, the Jev call's `jevTokens` and `jevMs`, and the prompt's first 200 characters) is appended to `~/.claude/frugal/status/<session>.verdicts.jsonl`, so a chat view can show each message's effort afterwards. When a session ends its `.json` keeps its stats, marked `ended`, for weekly savings estimates.
- Next to each session's status text, `~/.claude/frugal/status/<session>.json` holds the same status plus the verdict, this session's stats (everything `/frugal stats` shows) and the Jev cost, for status lines that show more. It is rewritten whenever the status changes; when the session ends it keeps only `{ v, session, updatedAt, ended: true }`.
- `/frugal stats` shows the session's verdicts, Jev cost and output tokens by effort level.
- `/frugal off` and `/frugal on` pause and resume the mod.
- Thresholds, timeout, fallback models, the untyped-turn ceiling, the trim size and the trimmed tools are in `/config`.
- Saved full outputs are never deleted automatically; clear `~/.claude/frugal/output/` when you like.

## Calibration report

`node bin/calibrate.mjs [--status <dir>] [--team <dir>] [--holdout 0.3] [--min-tasks 15] [--json]` compares verdicts with how Chatdeck team tasks turned out (rework per effort level, accepted versus abstained verdicts at each confidence and probability cut, older part versus held-out newer part). It is read-only and changes no setting. With few tasks it says "not enough data". Its test: `node --test tests/calibrate.cli.mjs`.
