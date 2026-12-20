import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const PULL_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g;
const COMMAND_TIMEOUT_MS = 20_000;

/**
 * @typedef {"open" | "merged" | "closed"} PullState
 * @typedef {{ url: string, repo: string, number: number, title?: string, state?: PullState, checkedAt?: number }} Pull
 */

// `gh pr create` run as a command, not quoted inside one such as `grep "gh pr create"`.
const RUNS_GH_PR_CREATE = /(?:^|[;&|(]|\n)\s*(?:\w+=\S*\s+)*gh\s+pr\s+create\b/g;

/** True for a tool call that opens a pull request: a shell command running `gh pr create`, or a GitHub tool that creates one. */
export function opensPullRequest(toolName, input) {
  if (/create_pull_request|pull_request_create/i.test(toolName ?? "")) return true;
  if (typeof input?.command !== "string") return false;
  const command = withoutHeredocBodies(input.command);
  return [...command.matchAll(RUNS_GH_PR_CREATE)].some((match) => !insideQuotes(command, match.index));
}

// Heredoc bodies are data, such as a PR description, and their apostrophes would read as quotes.
function withoutHeredocBodies(command) {
  const lines = [];
  const terminators = [];
  for (const line of command.split("\n")) {
    if (terminators.length) {
      if (line.trim() === terminators[0]) terminators.shift();
      continue;
    }
    lines.push(line);
    for (const match of line.matchAll(/<<-?\s*(['"]?)(\w+)\1/g)) terminators.push(match[2]);
  }
  return lines.join("\n");
}

function insideQuotes(text, index) {
  let quote;
  for (let position = 0; position < index; position++) {
    const character = text[position];
    if (character === "\\" && quote !== "'") position++;
    else if (quote ? character === quote : character === '"' || character === "'") quote = quote ? undefined : character;
  }
  return quote !== undefined;
}

export function pullURLs(text) {
  return [...new Set([...String(text ?? "").matchAll(PULL_URL)].map((match) => canonicalURL(match)))];
}

function canonicalURL([, owner, repo, number]) {
  return `https://github.com/${owner}/${repo}/pull/${number}`;
}

export function pullFromURL(url) {
  const [match] = [...url.matchAll(PULL_URL)];
  return { url, repo: `${match[1]}/${match[2]}`, number: Number(match[3]) };
}

/** URLs of pull requests opened in these assistant messages, as the message API returns them. */
export function pullsOpenedInMessages(messages) {
  const urls = new Set();
  for (const message of messages) {
    for (const part of message.content ?? []) {
      if (part.type !== "tool" || !opensPullRequest(part.name, part.state?.input)) continue;
      const output = (part.state?.content ?? []).map((content) => content.text ?? "").join("\n");
      for (const url of pullURLs(output)) urls.add(url);
    }
  }
  return [...urls];
}

export function pullStatus(pull) {
  const checks = pull.statusCheckRollup ?? [];
  const results = checks.map(check => check.conclusion || check.state || check.status);
  const failed = results.some(value => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(value));
  const pending = results.some(value => !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(value));
  return {
    title: pull.title,
    state: pull.state.toLowerCase(),
    draft: !!pull.isDraft,
    conflict: pull.mergeable === "CONFLICTING",
    review: pull.reviewDecision || "",
    ci: !results.length ? "" : failed ? "failed" : pending ? "pending" : "passed",
  };
}

export async function fetchPull(url) {
  const fields = "state,title,isDraft,mergeable,reviewDecision,statusCheckRollup";
  const { stdout } = await run("gh", ["pr", "view", url, "--json", fields], { timeout: COMMAND_TIMEOUT_MS });
  return pullStatus(JSON.parse(stdout));
}

/** Pull requests whose head is the directory's current branch, unless that is the default branch. */
export async function branchPullURLs(directory) {
  const git = (...args) => run("git", ["-C", directory, ...args], { timeout: COMMAND_TIMEOUT_MS }).then((r) => r.stdout.trim());
  const branch = await git("rev-parse", "--abbrev-ref", "HEAD").catch(() => "");
  if (!branch || branch === "HEAD") return [];
  const defaultBranch = (await git("symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "")).replace(/^origin\//, "");
  if (branch === defaultBranch || branch === "main" || branch === "master") return [];
  const { stdout } = await run("gh", ["pr", "list", "--head", branch, "--state", "all", "--json", "url"], {
    cwd: directory,
    timeout: COMMAND_TIMEOUT_MS,
  });
  return JSON.parse(stdout).map((pull) => pull.url);
}

/** A session archives once every pull request it opened is done and at least one merged. */
export function shouldArchive(pulls) {
  return pulls.every(pull => !pull.stale && (pull.state === "merged" || pull.state === "closed")) && pulls.some(pull => pull.state === "merged");
}
