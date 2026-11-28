# Security

Frugal is a Claude Code plugin that runs on your machine. It writes only under `~/.claude/frugal` (status files and saved full tool outputs). Its only network request is to TypeSafe's API (`api.typesafe.ai`), made only when `TYPESAFE_API_KEY` is set: it sends the start of each prompt you type, the end of the reply it answers, and each subagent's task. See [frugal/README.md](frugal/README.md).

## Reporting a problem

Please don't open a public issue for a security problem. Report it privately through GitHub: the **Security** tab → **Report a vulnerability**.

Say what's affected, how to reproduce it, and what someone could do with it. You'll get a reply within a week.

## Supported versions

Only the latest version on `main` is supported.
