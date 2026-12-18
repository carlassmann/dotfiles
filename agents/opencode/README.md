# opencode

- `opencode.json` defaults to GPT-6.3 Astra in **ChatGPT Pool**. Select **Claude Pool**
  for Claude. With the ChatGPT pool available, the subscription plugin hides direct
  OpenAI chat models. GPT-Live uses the direct OpenAI API key.
- `agent/` holds tracked custom opencode agents.
- `package.json` provides dependencies for local extensions.
- `plugins/subscription-usage` shows 5h and weekly windows for each enabled shared Claude
  and ChatGPT account, the direct ChatGPT plan, and OpenCode spend. The server collects them behind
  an RPC, cached for a minute. The TUI gets `/subs` (aliases `/quota`, `/limits`); Desktop gets
  a pill showing the selected provider's remaining percentages and next reset. Pool percentages
  average known accounts per window. The popover shows each account with a marker for the
  time left so usage outpacing the reset stands out.
  Claude numbers come from rate-limit headers CLIProxyAPI saw on real traffic, so they cost no
  extra Anthropic calls. Built-in `/usage` shows OpenCode workspace budgets per model.
  `./install.sh` installs its dependencies and builds the Desktop bundle (`bun run build`,
  `bun run check`); the Desktop GUI API is experimental.
- `plugins/pr-sessions` links sessions to the pull requests they open (`gh pr create` output,
  else the PRs of a worktree session's branch) and archives a session once every PR is merged
  or closed. Desktop shows the PRs in a pill above the composer; links open in the in-app
  browser, and its **Archive when merged** switch opts a session out (stored in the session's
  metadata). The server part checks PR states with `gh` every five minutes and keeps its state
  in `~/.local/state/opencode/pr-sessions.json`. A session restored after archiving stays
  until it opens another PR.
