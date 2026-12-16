# Bring a PR into main (owner approved)

Before starting, resuming, marking ready or merging, check `gh pr view N --json author,isDraft,state`. Stop on any draft except the user's own explicitly approved PR, even if a bot authored it or the batch was approved. Only mark the user's own approved draft ready.

Repo <owner/repo>; always `gh ... -R <owner/repo>`. Read AGENTS.md, the coding standards and the PR-writing guidance first. Your task names the PR and the required change.

Owner rule: find the simple fix at the root. No band-aids, dead code or test bloat, and no complexity the problem doesn't need. If your task gives a line budget, it is a hard limit (code plus tests, excluding generated files). If no simple fix works within it, stop and report what you tried; the issue may stay open, which beats a complicated fix.

1. Check out the PR in your worktree. Merge origin/main into it first, before any check (no rebase, no force push); resolve conflicts keeping both sides' intent.
2. Make the required change. Commits list the human author only, no AI trailers.
3. Iterate with targeted tests; then the repo's format, check and full test commands must pass. Machines are shared: run heavy commands through the repo's queue, kill only PIDs you started, never by pattern.
4. If you changed behavior beyond the merge, run the repo's independent reviews and fix real findings at the root. Keep code and intent reviewers archived. Use OpenCode subagents and immediately archive each reviewer ID, or `opencode run --archived -m` when nested subagents are unavailable. Use the newest Claude Opus and newest OpenAI model at `#high`. Never use the `claude`, `codex` or `counselors` CLIs.
5. Push. Update the PR description to match the final diff. Sign comments with your harness and model.
6. Run the repo's required signoff (local CI) on the pushed head; retry known load flakes up to 3 times; fix real failures.
7. Enable auto-merge pinned to the signed head. Stay until merged; if the merge queue ejects it, fix and repeat 6–7.

Never end your turn while checks, CI or reviewers run; wait for them in-turn.

Scope: read the issue body and decisions before comments. Give reviewers the original request, the rule that must hold, and evidence. Fix the whole problem, not a minimal slice. Never drop a requirement without explicit owner approval. Block on real gaps or regressions, not speculative variations. Before creating or editing issues, search for the underlying cause; consolidate confirmed duplicates with their evidence only as approved. Report unrelated findings instead of automatically filing them.

Review findings: treat each one as a reason to look for a different simple design that makes the problem impossible, not to add a guard, state, mode or helper to the current one. If a finding needs a new mechanism, findings keep coming in one area, or review hasn't converged after 4 rounds, stop patching and report the design tension and the different simple design that would end it, or that none exists. Never ask reviewers to downgrade findings. One-way doors (schema, stored values, migrations) need the owner's explicit yes; ask if the task doesn't say you have it.

Never touch other PRs. Final line: PR <full URL>, head <SHA>, checks and reviews <state>.
