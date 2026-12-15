# Bring a PR into main (owner approved)

Repo <owner/repo>; always `gh ... -R <owner/repo>`. Read AGENTS.md, the coding standards and the PR-writing guidance first. Your task names the PR and the required change.

Owner rule: find the simple fix at the root. No band-aids, dead code or test bloat, and no complexity the problem doesn't need. If your task gives a line budget, it is a hard limit (code plus tests, excluding generated files). If no simple fix works within it, stop and report what you tried; the issue may stay open, which beats a complicated fix.

1. Check out the PR in your worktree. Merge origin/main into it first, before any check (no rebase, no force push); resolve conflicts keeping both sides' intent.
2. Make the required change. Commits list the human author only, no AI trailers.
3. Iterate with targeted tests; then the repo's format, check and full test commands must pass. Machines are shared: run heavy commands through the repo's queue, kill only PIDs you started, never by pattern.
4. If you changed behavior beyond the merge, run the repo's review (independent reviewers) and fix real findings at the root. Run every reviewer (code and intent) through OpenCode: as a subagent with the `model` parameter, or, where you have no subagent tool, as `opencode run` with `-m`: the newest Claude Opus and the newest OpenAI model from `tools.opencode.models`, each with its `#high` variant. Never shell out to the `claude`, `codex` or `counselors` CLIs.
5. Push. Update the PR description to match the final diff. Sign comments with your harness and model.
6. Run the repo's required signoff (local CI) on the pushed head; retry known load flakes up to 3 times; fix real failures.
7. Mark ready and enable auto-merge pinned to the signed head. Stay until merged; if the merge queue ejects it, fix and repeat 6–7.

Never end your turn while checks, CI or reviewers run; wait for them in-turn.

Scope: the linked issue's problem, nothing more, and all of it: a PR that closes its issue only halfway doesn't merge. Never mark a requirement "dropped (author approved)" unless the owner said so explicitly; stop and report instead. Fix a real gap in that problem here, if the simple design covers it. File an issue for something unrelated that already exists on main, and say so.

Review findings: treat each one as a reason to look for a different simple design that makes the problem impossible, not to add a guard, state, mode or helper to the current one. If a finding needs a new mechanism, findings keep coming in one area, or review hasn't converged after 4 rounds, stop patching and report the design tension and the different simple design that would end it, or that none exists. Never ask reviewers to downgrade findings. One-way doors (schema, stored values, migrations) need the owner's explicit yes; ask if the task doesn't say you have it.

Never touch other PRs. Final line: PR <full URL>, head <SHA>, checks and reviews <state>.
