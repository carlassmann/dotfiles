import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const REQUEST_TIMEOUT_MS = 10_000;
const PROXY_PROFILE = join(homedir(), ".cli-proxy-api/client.json");
const LOCAL_PROXY_URL = "http://127.0.0.1:8317";
// Written by `agent-proxy reset-first` on the proxy host; knows weekly resets of idle accounts.
const ROUTING_PRIORITIES = join(homedir(), ".cli-proxy-api/routing-priorities.json");

export async function usageReport(client, now = Date.now()) {
  const credentials = await activeCredentials(client);
  const sections = await Promise.allSettled([
    claudeProxySection(now),
    chatgptSection(credentials.openai, now),
    opencodeSection(credentials.opencode, now),
  ]);
  const titles = ["Shared Claude accounts", "ChatGPT", "OpenCode"];
  return sections
    .map((result, index) =>
      result.status === "fulfilled" ? result.value : `${titles[index]}\n  ${result.reason?.message ?? result.reason}`,
    )
    .filter(Boolean)
    .join("\n\n");
}

async function activeCredentials(client) {
  const response = await client.credential.list();
  const body = response?.data ?? response;
  const list = Array.isArray(body) ? body : (body?.data ?? []);
  return Object.fromEntries(list.filter((entry) => entry.active).map((entry) => [entry.integrationID, entry.value]));
}

async function getJson(url, headers, init = {}) {
  const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${new URL(url).host} returned HTTP ${response.status}`);
  return init.text ? response.text() : response.json();
}

// Claude: CLIProxyAPI records Anthropic's rate-limit headers from real traffic, so this reads
// them instead of polling /api/oauth/usage, which the reset-first timer already hits every minute.
async function claudeProxySection(now) {
  const profile = JSON.parse(await readFile(PROXY_PROFILE, "utf8").catch(() => "null"));
  if (!profile?.enabled) return undefined;
  const proxyURL = profile.role === "host" ? LOCAL_PROXY_URL : profile.url;
  const { files } = await getJson(`${proxyURL}/v0/management/auth-files`, {
    Authorization: `Bearer ${profile.management_key}`,
  });
  const accounts = files
    .filter((file) => file.provider === "claude" && !file.disabled)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const weeklyResets = await rankedWeeklyResets();
  const lines = accounts.map((account, index) => claudeAccountLine(account, weeklyResets[account.name], index === 0, now));
  return [`Shared Claude accounts (▶ = next new session)`, ...lines].join("\n");
}

async function rankedWeeklyResets() {
  const state = JSON.parse(await readFile(ROUTING_PRIORITIES, "utf8").catch(() => "{}"));
  return Object.fromEntries((state.ranked ?? []).map((account) => [account.name, account.reset * 1000]));
}

function claudeAccountLine(account, rankedWeeklyReset, isNext, now) {
  const signals = account.quota?.signals ?? {};
  const signal = (name) => signals[`Anthropic-Ratelimit-Unified-${name}`];
  const window = (key) => ({
    percent: Number(signal(`${key}-Utilization`)) * 100,
    resetsAt: Number(signal(`${key}-Reset`)) * 1000,
    limited: signal(`${key}-Status`) === "rejected",
  });
  const name = (account.email ?? account.label ?? account.id).replace(/@.*/, "");
  const observed = account.quota?.observed_at ? `seen ${relative(now - Date.parse(account.quota.observed_at))} ago` : "no traffic yet";
  let week = window("7d");
  if (!(week.resetsAt > now) && rankedWeeklyReset > now) week = { percent: NaN, resetsAt: rankedWeeklyReset, limited: false };
  return `${isNext ? "▶" : " "} ${name.padEnd(12)} 5h ${windowText(window("5h"), now)} · week ${windowText(week, now)} · ${observed}`;
}

async function chatgptSection(credential, now) {
  if (credential?.type !== "oauth") return undefined;
  const usage = await getJson("https://chatgpt.com/backend-api/wham/usage", {
    Authorization: `Bearer ${credential.access}`,
    "ChatGPT-Account-Id": credential.metadata?.accountID ?? "",
  });
  const windows = [usage.rate_limit?.primary_window, usage.rate_limit?.secondary_window].filter(Boolean);
  const lines = windows.map((window) => {
    const label = window.limit_window_seconds >= 86_400 ? "week" : `${Math.round(window.limit_window_seconds / 3600)}h`;
    return `  ${label.padEnd(5)} ${windowText({ percent: window.used_percent, resetsAt: window.reset_at * 1000, limited: usage.rate_limit.limit_reached }, now)}`;
  });
  return [`ChatGPT (${usage.plan_type ?? "plan"})`, ...lines].join("\n");
}

async function opencodeSection(credential, now) {
  if (credential?.type !== "oauth") return undefined;
  const headers = { Authorization: `Bearer ${credential.access}` };
  const [csv, go] = await Promise.all([
    getJson("https://opencode.ai/console/api/v2/usage/export?range=30d", headers, { text: true }),
    getJson("https://opencode.ai/inference/go/v1/usage", headers).catch(() => undefined),
  ]);
  const spend = spendByRange(csv, credential.metadata?.accountID, now);
  const lines = [`  spend  today ${dollars(spend.today)} · 7d ${dollars(spend.week)} · 30d ${dollars(spend.month)}`];
  for (const [label, meter] of Object.entries(go?.usage ?? {})) {
    lines.push(`  go ${label.padEnd(7)} ${windowText({ percent: meter.percent, resetsAt: Date.parse(meter.resetsAt), limited: meter.status === "rate-limited" }, now)}`);
  }
  return [`OpenCode (${credential.metadata?.orgName ?? "console"})`, ...lines].join("\n");
}

function spendByRange(csv, accountID, now) {
  const [header, ...rows] = csv.trim().split(/\r?\n/).map((line) => line.split(","));
  const column = (name) => header.indexOf(name);
  const today = new Date(now).toISOString().slice(0, 10);
  const weekStart = new Date(now - 6 * 86_400_000).toISOString().slice(0, 10);
  const spend = { today: 0, week: 0, month: 0 };
  for (const row of rows) {
    if (accountID && row[column("user_id")] !== accountID) continue;
    const cost = Number(row[column("cost_usd")]) || 0;
    const day = row[column("day")];
    spend.month += cost;
    if (day >= weekStart) spend.week += cost;
    if (day === today) spend.today += cost;
  }
  return spend;
}

function windowText({ percent, resetsAt, limited }, now) {
  if (!Number.isFinite(resetsAt) || !resetsAt) return "unknown";
  if (resetsAt <= now) return "reset, starts on next use";
  const used = Number.isFinite(percent) ? `${Math.round(percent)}%`.padStart(4) : "   ?";
  return `${limited ? "LIMIT" : used} resets ${clock(resetsAt, now)} (in ${relative(resetsAt - now)})`;
}

function clock(time, now) {
  const date = new Date(time);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  const hour = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return sameDay ? hour : `${date.toLocaleDateString([], { weekday: "short" })} ${hour}`;
}

function relative(milliseconds) {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}

function dollars(amount) {
  return `$${amount.toFixed(2)}`;
}
