# Bring a PR into main (owner approved)

Repo <owner/repo>; always `gh ... -R <owner/repo>`. Read AGENTS.md, the coding standards and the PR-writing guidance first. Your task names the PR and the required change.

Owner rule: "I don't want smallest slices, I want a good system that is set up properly. Hacking features in is a bad idea." Fix root causes; no band-aids, dead code or test bloat.

1. Check out the PR in your worktree. Merge origin/main into it first, before any check (no rebase, no force push); resolve conflicts keeping both sides' intent.
2. Make the required change. Commits list the human author only, no AI trailers.
3. Iterate with targeted tests; then the repo's format, check and full test commands must pass. Machines are shared: run heavy commands through the repo's queue, kill only PIDs you started, never by pattern.
4. If you changed behavior beyond the merge, run the repo's review (independent reviewers) and fix real findings at the root.
5. Push. Update the PR description to match the final diff. Sign comments with your harness and model.
6. Run the repo's required signoff (local CI) on the pushed head; retry known load flakes up to 3 times; fix real failures.
7. Mark ready and enable auto-merge pinned to the signed head. Stay until merged; if the merge queue ejects it, fix and repeat 6–7.

Never end your turn while checks, CI or reviewers run; wait for them in-turn.

No follow-ups: gaps in this PR's own scope (missed case, missing path, parity, existing data needing a backfill) are fixed here. File an issue only for something unrelated that already exists on main, and say so.

Review convergence: if review hasn't converged after 4 rounds, add no more patches. Stop and report the design tension behind the repeated findings and the root-cause redesign that would end them. Repeated findings in one area mean the state model is wrong. Never ask reviewers to downgrade findings. One-way doors (schema, stored values, migrations) need the owner's explicit yes; ask if the task doesn't say you have it.

Never touch other PRs. Final line: PR <full URL>, head <SHA>, checks and reviews <state>.
