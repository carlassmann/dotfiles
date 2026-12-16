# Issue triage (read-only)

Search beyond this batch for a common cause. For confirmed matches, name one canonical issue, its outcome and evidence to preserve, and duplicates to close. Different symptoms can share a cause; a shared area alone proves nothing. Keep speculative edge cases out of acceptance.

Repo: <owner/repo> (always `gh ... -R <owner/repo>`). Read code at origin/main in <checkout path>. Do NOT check out, edit, comment, label or close anything. Read the repo's issue-writing guidance first, if it has one.

Goal: shrink the time from finding a bug to fixing it by clearing the backlog. For each issue: `gh issue view N --comments`, check origin/main and recently merged PRs (`gh pr list --state merged --search "N"` and by keywords), then decide:
- FIXED: already fixed on main (name the PR or commit) → close.
- DUP: duplicate of #X → close.
- STALE: obsolete, too vague to act on, or not worth doing → close, one-sentence reason.
- BOT: a clear, bounded bug an agent can fix as is.
- HUMAN: needs an owner decision; the exact question in one sentence.
- REWRITE: real but unclear or too broad; what it should say or how to split it.

Skip pinned boards and other non-work items.

Output: append ONE tab-separated line per issue to <output file>, no header:
`<issue>\t<FIXED|DUP|STALE|BOT|HUMAN|REWRITE>\t<ref PR/issue or ->\t<reason or question, one sentence>`
Then reply only "done <count>". Don't run the app or tests.
