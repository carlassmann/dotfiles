---
name: clear-backlog
description: Drive a repository's open pull requests and issues to zero. Review one candidate at a time on voice calls and batches of 10 in text. Use when the user wants to clear, burn down, or get rid of a PR or issue backlog, or asks to merge or close everything open.
---

# Clear backlog

Goal: every eligible PR merged or closed, every issue fixed, closed or turned into a clear task. The user decides, you prepare and execute. Never merge, close or post anything the user didn't approve.

Briefs live next to this file. Fill in the placeholders once per repo and save the filled copies under `~/.cache/clear-backlog/<repo>/`, with verdict files and a pending-fixers list; agents read them from there.

Read the repo's AGENTS.md first: its push, PR, signoff, merge-queue and issue rules apply to you and to every agent you start.

## 1. Scope

List open PRs by author (`gh pr list --json number,author,isDraft,createdAt,mergeStateStatus`). Ask whose PRs count (bots, the user, named teammates) if it isn't clear. Leave other humans' PRs out unless asked, and treat the user's own drafts as work in progress. Oldest first.

Never consider another author's draft for merge, including bot drafts. Compare `author.login` with the user's confirmed GitHub login; if uncertain, skip the draft. Filter before filling batches of 10, including cached lists. Only the user's own drafts can be included with explicit approval. A draft can inform related work read-only.

Recheck `gh pr view N --json author,isDraft,state` before acting, resuming, scheduling, marking ready or merging. If another author's PR becomes a draft, stop, cancel scheduled merge attempts and leave it to the author. Prior batch approval never overrides this. Reconsider only after the author marks it ready.

## Switchable review modes

Honor the user's latest explicit choice until they switch: “audio” means one candidate at a time; “classic chat” means the batches of 10 below. Without an explicit choice, default to audio for calls and voice delegations, classic chat for text. Record the mode in the pending list. Switching preserves decisions, pending work and the next undecided item. A mode switch never approves anything.

In audio mode or when asked to go one by one in chat, replace all batch sizing, presentation and approval steps below with this loop:

1. Keep prior decisions and active assignments. Evaluate only the next eligible candidate, checking live status even for cached verdicts.
2. Keep the decision brief readable in 30 seconds or less (aim for 15 seconds spoken on calls). Start with the plain PR URL. Then give four short points:
   1. **Problem:** exact user path or workflow, trigger, visible behavior and consequence.
   2. **Change:** how the PR fixes it and what remains unresolved.
   3. **Worth it?** Give +/− lines and file count. Judge whether the solution is proportionate. Explain material risks or the design tradeoff worth discussing.
   4. **Options:** close, merge or revise. Recommend one with a concrete reason. Wait for a decision; “next” alone authorizes no action.
3. Start the approved merge or closure and track it through completion. For revision, assign a subagent a fresh dedicated worktree, have it verify the result, and present a fresh decision brief on return. Revision alone never authorizes merge or closure. Respect design-only limits. A plain hold stays untouched.
4. Once dispatched, discuss the next candidate while work continues. Record blockers separately. Never repeat an assignment or infer approval for another candidate. All eligibility, review and merge gates still apply.

## 2. Triage, 10 at a time in text

Group by proven cause before counting tickets. Before creating or updating an issue, search beyond the batch. Keep the issue that best describes the underlying failure, rewrite it around the user outcome, preserve distinct reproductions and decisions, and propose closing duplicates with links. Include the exact issues in the approval request. Similar symptoms alone are not proof.

Read the original issue body, decisions and comments. State the single rule that should hold, what proves it, and what is out of scope. Examples are evidence, not a growing specification. If several patches compensate for the same design flaw, reconsider the design before sizing a fix. Prefer removing the cause to a minimal slice or an expanding list of exceptions.

Before recommending a PR, ask: **What assumption makes this bug possible?** Explain the simplest complete correction in user terms. Use the same question when a review asks for another exception. Examples:

- Three screens say "processing" after a failure. All assume "not ready" means "processing". Use the existing lifecycle once, then let each screen present it.
- A missing conversation doesn't prove the owner added a contact. Omit unsupported attribution instead of storing new history that only helps future records.
- A URL without filters doesn't mean "reset my preferences". Distinguish navigation from an explicit reset where preferences are owned, not in every link.

Judge simplicity by how many assumptions and special cases disappear. A larger replacement can be simpler than a small patch.

Start one read-only agent per batch with `triage-pr.md` (PRs) or `triage-issue.md` (issues), filled in. Name overlaps you already know in the task (duplicate PRs, a PR that should reuse a merged mechanism, a related open PR). Run two batches in parallel at most.

Verdicts:
- PRs: MERGE, FIX (with the exact required change), CLOSE (with what happens to the linked issue), plus risk low/med/high.
- Issues: FIXED, DUP, STALE (close), BOT (ready to fix), HUMAN (one exact question), REWRITE (what it should say).

The bar is the user's: a simple fix at the root that fully closes its issue. A PR that fixes an issue only halfway is FIX or CLOSE, never MERGE as "an improvement". A fix that papers over a symptom is FIX or CLOSE, never MERGE. Two PRs solving one problem: keep one and fold the other in.

Size the PR against its problem. Say where its lines go (code, tests, patches, migrations), and name the simplest design that would fix the issue. A PR far larger than that design is FIX with a rebuild in the same PR (new commits on its branch that replace the old approach, no force push) and a line budget, or CLOSE with the issue left open when no simple fix exists: a bug isn't worth any amount of complexity.

## 3. Present the batch

Use one row per item. Link each number (`[#N](https://github.com/<owner/repo>/pull/N)`). Give Recommendation its own column in every batch.

| PR | Weight | Risk | Recommendation | User impact and required changes |
|---|---|---|---|---|
| [#N](https://github.com/<owner/repo>/pull/N) | +42/−10 · 6 files | Low | Fix | Describe the outcome, exact correction and proposed cap. |

Refresh `additions,deletions,changedFiles` from GitHub alongside author and draft status before presenting. Show current totals for every PR, including tests and generated files. For large diffs, explain where the lines go. Keep proposed caps separate from measured weight. Omit Weight for issue batches.

Finish one batch (every item merged, closed, handed to a fixer or explicitly held) before presenting the next; triage the next batch in the background at most. Mark high risk and one-way doors (schema fields, stored enum values, migrations, public API) explicitly; they need the user's explicit yes. Ask: "batch N ok, or name what to change". Don't act before the answer.

## 4. Execute an approved batch

- **MERGE:** confirm the current head has the repo's required signoff, then `gh pr merge N --auto --squash --match-head-commit <sha>`. Only run `gh pr ready` for the user's own explicitly approved draft. A failed or stale signoff becomes a small FIX (rerun, re-sign).
- **CLOSE:** close with a short, signed comment giving the reason. Reword or close the linked issue as the verdict says; edit the issue body rather than adding a comment when the direction changes.
- **FIX:** start one implementation agent per PR, in its own worktree, with `fix-brief.md` and the exact required change. Unrelated PRs never share an agent. PRs touching the same files run one after the other.

Throttle: count running agents and the local check queue before starting more. Rate limits and a saturated test queue cost more than waiting. Keep a pending list on disk and start the next fixer when one finishes.

## 5. Shepherd

- Agents often end their turn while checks or reviewers run. Nudge: "don't end your turn while a check runs; continue to <next step>".
- After a rate limit, resume each failed agent with where it left off.
- Children can't watch PRs. Check merge state yourself when notified, and re-queue a PR the merge queue ejected (merge main, re-sign, re-enable auto-merge). Investigate repeated ejections by the same test as a flake on main, not the PR's fault.
- Turn auto-merge off on a PR whose last change no reviewer has seen, or whose review hasn't converged.

## 6. Review convergence

A review finding is a reason to look for a different simple design that makes the problem impossible, not to add one more guard to the current one. Findings that keep coming, or a fix that needs a new mechanism, mean the design is wrong; at the latest after four rounds, stop patching. The agent reports:
- what the reviewer still finds,
- the design tension behind the repeated findings,
- a different simple design that ends them, or that none exists.

Then decide, following the user's rules:
- Prefer the simpler redesign. With no simple design, drop that part or close the PR and leave the issue open; never ship the complicated one.
- Never accept a dispute while one reviewer still scores low, and never ask reviewers to downgrade findings.
- Typical fixes: one source of truth instead of derived state; a stored field written where the event happens, instead of scanning history; a server-side state machine instead of client timing; one shared rule instead of copies per surface.
- Give a redesign to a fresh agent when the old one carries many rounds of context. The review count restarts.

## 7. Report

Short status after each batch and when asked: merged, closed, FIX in progress (round, head, what it waits on), decisions needed. Note backlog growth (new PRs per day) when it outpaces clearing, and offer to fix the source: the bot or pipeline that opens them.
