# PR triage (read-only)

Check `author.login` and `isDraft` live first. Skip drafts entirely unless authored by the user and explicitly in scope. This includes bot drafts. Return no verdict for skipped PRs.

Read issue bodies and decisions, not just comments. Group related reports by proven cause across batches. State the rule the fix should restore. Reject partial fixes. If variants keep needing patches, compare replacing the flawed design with continuing to patch it. Recommend a complete simple design or hold; do not turn speculative cases into requirements.

Repo: <owner/repo> (always `gh ... -R <owner/repo>`). Read code at origin/main in <checkout path> (`git fetch origin main`, `git show origin/main:<path>`). Do NOT check out, edit, commit, push, comment, label, close or merge anything.

Goal: zero PR backlog. For each PR decide MERGE, FIX or CLOSE.

For each PR:
1. `gh pr view N --json title,body,isDraft,files,closingIssuesReferences,statusCheckRollup,mergeable` and `gh pr diff N`. Read the linked issues.
2. Against main: is the bug still there, or fixed or superseded by another merged or open PR (`gh pr list --state all --search "<issue#>"`)? Does it conflict?
3. Judge the fix: root cause, not a band-aid; fits the repo's coding standards; no hacks, dead code or test bloat; size proportional to the problem. The owner's rule: "I don't want smallest slices, I want a good system that is set up properly. Hacking features in is a bad idea."
4. Verdict:
   - MERGE: correct, proportionate, still needed, signoff green (or trivially re-signable). Remaining issues are nits.
   - FIX: worth keeping; name the concrete required change, or the real reason signoff failed, or the conflict.
   - CLOSE: obsolete, duplicate, wrong approach, or not worth its weight. Say what happens to the linked issue (close, keep open, reword to what).
   Risk: low/med/high (high = data, auth, billing, privacy, live call path). Flag one-way doors.

Output: append ONE tab-separated line per PR to <output file>, no header:
`<pr>\t<MERGE|FIX|CLOSE>\t<risk>\t<linked issues>\t<what it changes for users, one sentence>\t<why; for FIX the exact change>`
Then reply only "done <count>". Don't run the app or tests.
