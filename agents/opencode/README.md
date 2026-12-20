# opencode

- `opencode.json` defaults to GPT-6.3 Astra in **ChatGPT Pool**. Select **Claude Pool**
  for Claude. With the ChatGPT pool available, the subscription plugin hides direct
  OpenAI chat models. GPT-Live uses the direct OpenAI API key.
- `agent/` holds tracked custom opencode agents.
- `plugins/subscription-usage` shows the selected provider's quota and next reset above the
  Desktop composer, beside the session PR pill. It also adds quota labels to the model picker.
  Click the pill to compare all plans in one view, selected provider first. The thick bar shows
  quota left, the thin one shows time left. Early depletion estimates assume constant usage
  since the window started and appear after ten minutes. Sparklines keep up to 60 samples in
  memory per window. The server caches results for a minute. The TUI gets `/subs` (aliases
  `/quota`, `/limits`).
  Claude numbers come from rate-limit headers CLIProxyAPI saw on real traffic, so they cost no
  extra Anthropic calls. Built-in `/usage` shows OpenCode workspace budgets per model.
- `plugins/pr-sessions` links sessions to the pull requests they open (`gh pr create` output,
  else the PRs of a worktree session's branch) and archives a session once every PR is merged
  or closed and at least one merged. Click **PRs** for all tracked sessions, including archived
  sessions. **Blocked** filters active sessions by failing checks, conflicts or requested changes.
  The composer pill and session context menu open the session's PRs. Current-session links use
  the in-app browser when available. The auto-archive switch is stored in session metadata.
  The server checks PR states with `gh` every five minutes and keeps its state
  in `~/.local/state/opencode/pr-sessions.json`. A session restored after archiving stays
  until it opens another PR.

Both plugins use OpenCode 2.6.4 and Desktop GUI contract 1.22. `./install.sh` installs the
server dependencies. Desktop loads `gui/init.ts` directly via `gui/plugin.toml`. Review any
local plugin trust prompts after edits. Both plugins request only `server-rpc`.
Run `work slot -- bun run check` and `work slot -- bun test` in each plugin directory.
