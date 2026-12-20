import { describe, expect, test } from "bun:test";
import { opensPullRequest, pullStatus, pullsOpenedInMessages, pullURLs, shouldArchive } from "./pulls.js";

test("summarizes GitHub checks and legacy statuses without treating absent checks as passing", () => {
  const status = (...checks) => pullStatus({ state: "OPEN", statusCheckRollup: checks }).ci;
  expect(status()).toBe("");
  expect(status({ state: "SUCCESS" }, { conclusion: "SKIPPED" })).toBe("passed");
  expect(status({ status: "IN_PROGRESS", conclusion: "" })).toBe("pending");
  expect(status({ state: "PENDING" }, { conclusion: "FAILURE" })).toBe("failed");
  expect(pullStatus({ state: "OPEN", mergeable: "CONFLICTING", reviewDecision: "CHANGES_REQUESTED" })).toMatchObject({
    conflict: true,
    review: "CHANGES_REQUESTED",
  });
});

const shellCall = (command, output) => ({
  type: "tool",
  name: "shell",
  state: { input: { command }, content: [{ type: "text", text: output }] },
});

describe("pull requests a session opened", () => {
  test("come from gh pr create, also after other commands on earlier lines", () => {
    expect(opensPullRequest("shell", { command: "git push -u origin HEAD\ngh pr create --fill" })).toBe(true);
    expect(opensPullRequest("github_create_pull_request", {})).toBe(true);
    expect(opensPullRequest("shell", { command: "cd app && GH_TOKEN=x gh pr create --fill" })).toBe(true);
    expect(opensPullRequest("shell", { command: "gh pr view 4230" })).toBe(false);
  });

  test("not from commands that only mention gh pr create", () => {
    expect(opensPullRequest("shell", { command: `jq 'select(.cmd|test("gh pr create"))' log.json` })).toBe(false);
    expect(opensPullRequest("shell", { command: "grep -c 'gh pr create' ctx.json" })).toBe(false);
    expect(opensPullRequest("write", { content: "gh pr create --fill" })).toBe(false);
    expect(opensPullRequest("shell", { command: `bun -e 'check({ command: "git push && gh pr create" })'` })).toBe(
      false,
    );
    expect(opensPullRequest("shell", { command: `git commit -m "it's done" && gh pr create --fill` })).toBe(true);
    const bodyFromHeredoc =
      "cat > body.md <<'EOF'\nIt doesn't `break` \"quotes\"\nEOF\ngh pr create --body-file body.md";
    expect(opensPullRequest("shell", { command: bodyFromHeredoc })).toBe(true);
  });

  test("ignore links in reviews and other commands", () => {
    const messages = [
      {
        content: [
          shellCall("gh pr view https://github.com/acme/app/pull/1", "https://github.com/acme/app/pull/1"),
          shellCall("git push && gh pr create --fill", "remote: ok\nhttps://github.com/acme/app/pull/2\n"),
          { type: "text", text: "Opened https://github.com/acme/app/pull/3" },
        ],
      },
    ];
    expect(pullsOpenedInMessages(messages)).toEqual(["https://github.com/acme/app/pull/2"]);
  });

  test("drop fragments and duplicates", () => {
    expect(
      pullURLs("https://github.com/acme/app/pull/7#issuecomment-1 and https://github.com/acme/app/pull/7"),
    ).toEqual(["https://github.com/acme/app/pull/7"]);
  });
});

describe("archiving", () => {
  test("waits until every pull request is done and one merged", () => {
    expect(shouldArchive([{ state: "merged" }, { state: "closed" }])).toBe(true);
    expect(shouldArchive([{ state: "merged" }, { state: "open" }])).toBe(false);
    expect(shouldArchive([{ state: "closed" }])).toBe(false);
    expect(shouldArchive([{ state: "merged" }, { state: "closed", stale: true }])).toBe(false);
    expect(shouldArchive([])).toBe(false);
  });
});
