# Frugal

A Claude Code plugin that lowers token spend:

- **Effort judge:** each prompt you type gets a reasoning effort (low → max) picked by TypeSafe's Jev model, falling back to your normal effort when Jev is unsure or unavailable.
- **Subagent routing:** subagents that name no model get haiku, sonnet or opus, picked by Jev or by a fixed fallback. The main session's model is never switched.
- **Subagent effort:** the same call picks each subagent's effort.
- **Tool output trimming:** huge tool results keep their start and end; the full text is saved to a file the model can read.

It works without a TypeSafe key too: routing then uses the fallback table and the effort judge stays idle.

## Install

In Claude Code (2.1.275 or later):

```
/plugin install frugal --marketplace tdl338/frugal
```

On older versions:

```
/plugin marketplace add tdl338/frugal
/plugin install frugal@frugal
```

Restart Claude Code afterwards. Then set `TYPESAFE_API_KEY` for the effort judge, and change thresholds and fallbacks in `/config`.

See [frugal/README.md](frugal/README.md) for setup, the status line, `/frugal` commands and what is sent to TypeSafe.

Frugal pairs with [Chatdeck](https://github.com/tdl338/chatdeck), a chat-first Herdr layout that shows Frugal's verdicts and savings. Each works without the other.

## Developing

```
claude plugin validate .
claude plugin test frugal
```

After a change, bump `version` in `frugal/.claude-plugin/plugin.json` and add a line to [CHANGELOG.md](CHANGELOG.md).

## License

MIT
