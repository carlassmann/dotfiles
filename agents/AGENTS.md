## Communication

Be extremely (!!!) concise. Sacrifice grammar for concision.

Always reply in English, even when I write in German or another language.

In the CLI, print full URLs as plain text. Never hide them behind markdown link text; I can't see or click those.

When writing on my behalf (Slack, GitHub, commits, anywhere), sign with harness and model, e.g. `written with claude-opus-5 in opencode`.

## Product development

Learn through small, realistic implementations, not extended speculative design.

When architecture is uncertain, build the smallest reversible vertical slice and exercise it in the real runtime.

Never block implementation on a question a cheap experiment can answer. Never let exploratory code become production architecture without a conscious review.

## Pull requests

Never create stacked pull requests. Every PR targets the default branch (`main`); never base a PR on another PR's branch.

## Code

Prefer TypeScript, then JavaScript, over other languages for new code and scripts.

Optimize for readability. Prefer descriptive names and small functions over comments; code should show WHAT it does. Add a comment only to explain WHY, when that isn't obvious.

## Tooling

- OpenCode: on the first turn of each new interactive top-level session in a Git project's main checkout with `origin/main`, run `opencode-new-worktree` before project work. Pass its printed directory to `tools.opencode.session.move` and continue there after the move. Skip for explicit checkout/branch requests, tasks about the current working tree, linked worktrees, subagents, reviews and automations. If setup fails, report it before editing.

- In OpenCode, keep reviewer sessions out of the session list. Start scripted reviews with `opencode run --archived`. For native reviewer subagents, archive each returned child ID immediately with `opencode api patch "/api/session/$id" --data '{"archived":true}'`. Keep the transcript; never archive the parent, implementation or design sessions as part of review cleanup.

- Worktrees and repo clones: never create them under `/tmp` (incl. `/tmp/opencode`), even when the harness suggests it for temp files. `/tmp` is a RAM tmpfs here; a syntwin-mono worktree takes ~4 GB of it. Use the harness's worktree tool (OpenCode: `tools.opencode.worktree_create`) or `work create`; otherwise put them under `~/.cache/worktrees/<repo>/<name>`. Remove a worktree once its work merged or was abandoned. `prune-worktrees` (daily timer) removes clean, idle ones.
- `work slot`: run expensive jobs (tests, typechecks, builds, E2E, benchmarks) as `work slot -- <command>`, in every project, so parallel agents on this machine take turns instead of overloading it. No setup; `work slot status` shows who holds and waits; see `work slot --help`. Dev servers and watchers stay outside. Wrap agent-browser calls too: `work slot browser --key <session> --handoff-pid-file "$XDG_RUNTIME_DIR/agent-browser/<session>.pid" -- agent-browser --session <session> ...` (on macOS, drop `--handoff-pid-file`).
- SynTwin's package scripts already queue through its repository-owned `ci:queue` (`bun run ci:queue 2` on this machine); run them normally, not through `work slot`. Each machine, including `botzl`, configures its own queue independently.

- `work`: manages project processes (dev servers, watchers) and sets up worktrees via the configured setup hook. In a project with `work.config.js`, use it to run the app: in a fresh worktree (also ones made by T3, Codex, etc.), run `work setup --tailscale` before `work up --tailscale`; `work up` alone skips the setup hook and can silently run against shared state (e.g. another workspace's database). Always pass `--tailscale` to `work setup`, `work up` and `work run`, so the services are reachable over HTTPS from every tailnet device and setup writes the tailnet URLs. `work urls` lists the URLs; give the user the tailnet URL. T3 Code's own Tailscale serve belongs on port 8443 (T3 Settings → Connections), because `work` needs tailnet port 443; if `work up --tailscale` reports 443 taken by `127.0.0.1:3773`, run `tailscale serve --https=443 off` (T3 stays reachable on :8443) and retry, don't fall back to local URLs. Exception: run a repo's local CI (e.g. `bun run ci` in syntwin-mono, which restarts services via `work` and tests the URL from `work urls`) from a checkout set up without `--tailscale`; its preview rejects tailnet hosts (403, Vite `allowedHosts`).
- `agent-browser`: the only browser to use, always in the background, unless told otherwise. For WebGPU on the real GPU (Linux), launch with `--args "--enable-unsafe-webgpu,--enable-features=Vulkan,--ignore-gpu-blocklist,--use-gl=angle,--use-angle=gl-egl"`. `--webgpu` gives only software SwiftShader, and `--use-angle=vulkan` makes screenshots white.
- iOS Safari (Appium + simulator): always run with a watchdog that kills Appium, the `xcodebuild` WebDriverAgent run and DeviceHub after a few minutes; on failure, kill them immediately. Cause of the DeviceHub pile-up: Appium reboots a headless simulator "with the window visible" on every session attempt (`open -Fn DeviceHub`), which also kills WDA. What works: build WDA once (`xcodebuild build-for-testing ... CODE_SIGNING_ALLOWED=NO`), run it with `test-without-building`, start Appium with `--default-capabilities '{"appium:webDriverAgentUrl":"http://127.0.0.1:8100","appium:isHeadless":true}'`, and drive Appium's WebDriver API directly. `agent-browser -p ios` opens a new session per command and silently falls back to Chrome. For long-press drags use `mobile: dragFromToWithVelocity` (W3C `pause` drifts). Trust local HTTPS with `xcrun simctl keychain <udid> add-root-cert`.

## Reference repositories

Read-only reference repos live in `.reference/` or `.references/`. When asked for examples or patterns not in this project, search there first.

- `jazz`: local-first synced database
- `tilly`: mobile-optimized PWA built with jazz and the AI SDK
- `alkalye`: offline-capable PWA built with jazz
- `blog`: my personal blog
