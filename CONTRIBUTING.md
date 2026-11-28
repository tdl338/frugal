# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Before you start

For anything bigger than a small fix, open an issue first so we can agree on the approach.

## Making a change

1. Fork the repository and make a branch from `main`.
2. To try your copy, add it as a local marketplace and install it: `claude plugin marketplace add <your clone>`, then `claude plugin install frugal@frugal`. After each edit run `claude plugin update frugal@frugal` and restart Claude Code.
3. Check it:
   - `claude plugin validate .` passes.
   - `claude plugin test frugal` passes, and new behaviour has a test in `frugal/tests/frugal.test.ts`.
   - Try it both with and without `TYPESAFE_API_KEY` set.
4. Bump `version` in `frugal/.claude-plugin/plugin.json` and add a line to [CHANGELOG.md](CHANGELOG.md).
5. Don't commit paths with your own home folder in them, saved outputs from `~/.claude/frugal`, or keys. The automated check rejects home folder paths.
6. Open a pull request saying what changed and how you tested it.

`main` is protected: every change goes through a pull request, the check must pass, and history stays linear (squash merge).

## Style

- Match the code around you.
- Failures never block a turn: a Jev error, timeout or missing key falls back to the default settings.
- Never switch the main session's model (it throws away the prompt cache).
- Status and `/frugal` text is short and plain.

By contributing, you agree that your work is released under the [MIT License](LICENSE).
