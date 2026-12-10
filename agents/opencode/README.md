# opencode

- `opencode.json` holds global opencode config.
- `agent/` holds tracked custom opencode agents.
- `package.json` provides dependencies for local extensions.
- `plugins/subscription-usage` adds `/subs` (aliases `/quota`, `/limits`) to the TUI: 5h and
  weekly windows of each shared Claude account, ChatGPT plan windows, and OpenCode spend.
  Claude numbers come from rate-limit headers CLIProxyAPI saw on real traffic, so they cost no
  extra Anthropic calls. Built-in `/usage` shows OpenCode workspace budgets per model.
