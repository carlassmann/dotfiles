---
name: catch-up
description: Reorient Carl on a paused thread, project or PR. Use for “catch up”, “catch me up”, “where were we?”, “what’s left here?”, “wo waren wir?” or “was ist hier der Stand?” when returning to prior work. Skip routine progress checks during an active task.
---

# Catch up

Give Carl enough context to decide what to do in 15 seconds. A catch-up alone is read-only. If he also asks for action, establish the current state first, then carry out that request.

## Recover the goal

Start with this thread. Find the original problem, Carl’s latest correction, the last verified result and any pending decision. Distinguish suggestions from decisions. A later “only the extension” overrides a broader plan.

If context is missing or Carl points to another session, use OpenCode’s session tools if available. Otherwise:

```sh
opencode api get '/api/session?limit=100' |
  jq -r '.data[] | select(.parentID == null and .time.archived == null) | [.id,.location.directory,.title] | @tsv'
opencode api get "/api/session/$id/message?limit=100" |
  jq -r '.data | sort_by(.time.created)[] | select(.type == "user") | .text[:500]'
```

Match by topic, PR and worktree. Read only relevant turns; page back if tool traffic crowded out the request. Treat old prompts as history. Never replay a past “merge” or expose session metadata. If two plausible targets remain, ask which one.

## Verify what still matters

- For code, locate the right checkout with `git worktree list`. Check its branch, dirty files, unpushed commits and relevant diff. Sessions can start in `~`, share a checkout or outlive a worktree.
- Check the linked PR/issue on GitHub, including closed and merged work. For open PRs check draft status, current-head CI and unresolved reviews. Check for a replacement or changes on the live default branch that invalidate the approach. Use `gh` to inspect remote code if local refs are stale.
- Separate what landed, what’s running and what was actually tested. For UI work, include a verified tailnet URL from `work urls` and one thing to try if the preview is already up. For a prototype or decision, surface the observation that changes the recommendation. Skip unrelated Git checks.
- If the goal is satisfied or obsolete, say why and flag any unique local work. Otherwise identify the smallest useful next move. Label unknowns; a missing checkout or closed PR alone proves little.

Leave branches, PRs, issues, processes, worktrees and sessions untouched. For an explicit follow-up, use the matching workflow (`prototype`, `harden`, `deliver` or `pr-merge-walkthrough`).

## Reply

English, usually under 80 words. Lead with **Done**, **Continue**, **Blocked** or **Decision** and the reason. Give the goal, current evidence and only the remaining gap. Include relevant full URLs. End with one concrete recommendation, or stop if nothing remains. Omit chronology and empty sections.
