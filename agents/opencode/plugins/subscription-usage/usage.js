import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { duration } from "./format.js";

const REQUEST_TIMEOUT_MS = 10_000;
const PROXY_PROFILE = join(homedir(), ".cli-proxy-api/client.json");
const LOCAL_PROXY_URL = "http://127.0.0.1:8317";
const CHATGPT_USAGE = "https://chatgpt.com/backend-api/wham/usage";
// Written by `agent-proxy reset-first` on the proxy host; knows weekly resets of idle accounts.
const ROUTING_PRIORITIES = join(homedir(), ".cli-proxy-api/routing-priorities.json");
const HOUR_SECONDS = 3600;
const WINDOW_SECONDS = { "5h": 5 * HOUR_SECONDS, week: 7 * 24 * HOUR_SECONDS, monthly: 30 * 24 * HOUR_SECONDS };

/**
 * @typedef {{ label: string, windowSeconds: number, percent: number | null, resetsAt: number | null, limited: boolean }} UsageWindow
 * @typedef {{ id: string, label: string, next?: boolean, detail?: string, today?: string, windows: UsageWindow[] }} UsageItem
 * @typedef {{ id: string, title: string, error?: string, items: UsageItem[] }} UsageSection
 * @typedef {{ generatedAt: number, sections: UsageSection[] }} UsageReport
 */

/** @returns {Promise<UsageReport>} */
export async function collectUsage(credentials, now = Date.now(), profilePath = PROXY_PROFILE) {
  const proxy = proxyAccounts(profilePath);
  const sources = [
    ["claude", "Claude Pool", async () => claudeProxyItems(await proxy, now)],
    ["chatgpt-proxy", "ChatGPT Pool", async () => chatgptProxyItems(await proxy)],
    ["chatgpt", "ChatGPT", () => chatgptItems(credentials.openai)],
    ["opencode", "OpenCode", () => opencodeItems(credentials.opencode, now)],
  ];
  const sections = await Promise.all(
    sources.map(async ([id, title, load]) => {
      try {
        const loaded = await load();
        return loaded && { id, title: loaded.title ?? title, items: loaded.items };
      } catch (error) {
        return { id, title, error: String(error?.message ?? error), items: [] };
      }
    }),
  );
  return { generatedAt: now, sections: sections.filter(Boolean) };
}

async function getJson(url, headers, { text = false, ...options } = {}) {
  const response = await fetch(url, { ...options, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${new URL(url).host} returned HTTP ${response.status}`);
  return text ? response.text() : response.json();
}

async function proxyAccounts(profilePath) {
  const profile = JSON.parse(await readFile(profilePath, "utf8").catch(() => "null"));
  if (!profile?.enabled) return undefined;
  const proxyURL = profile.role === "host" ? LOCAL_PROXY_URL : profile.url;
  const url = `${proxyURL}/v0/management`;
  const headers = { Authorization: `Bearer ${profile.management_key}` };
  const { files } = await getJson(`${url}/auth-files`, headers);
  return { url, headers, files: files.filter((file) => !file.disabled) };
}

// Use recorded Anthropic headers rather than competing with the reset-first timer for quota reads.
async function claudeProxyItems(proxy, now) {
  const accounts = proxy?.files
    .filter((file) => file.provider === "claude")
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  if (!accounts?.length) return;
  const weeklyResets = await rankedWeeklyResets();
  return { items: accounts.map((account, index) => claudeAccount(account, weeklyResets[account.name], index === 0, now)) };
}

async function rankedWeeklyResets() {
  const state = JSON.parse(await readFile(ROUTING_PRIORITIES, "utf8").catch(() => "{}"));
  return Object.fromEntries((state.ranked ?? []).map((account) => [account.name, account.reset * 1000]));
}

function claudeAccount(account, rankedWeeklyReset, isNext, now) {
  const signals = account.quota?.signals ?? {};
  const signal = (name) => signals[`Anthropic-Ratelimit-Unified-${name}`];
  const window = (label, key) => ({
    label,
    windowSeconds: WINDOW_SECONDS[label],
    percent: finiteOrNull(Number(signal(`${key}-Utilization`)) * 100),
    resetsAt: finiteOrNull(Number(signal(`${key}-Reset`)) * 1000),
    limited: signal(`${key}-Status`) === "rejected",
  });
  let week = window("week", "7d");
  if (!(week.resetsAt > now) && rankedWeeklyReset > now) week = { label: "week", windowSeconds: WINDOW_SECONDS.week, percent: null, resetsAt: rankedWeeklyReset, limited: false };
  const observedAt = Date.parse(account.quota?.observed_at ?? "");
  return {
    id: account.name,
    label: (account.email ?? account.label ?? account.id).replace(/@.*/, ""),
    next: isNext,
    detail: Number.isFinite(observedAt) ? `seen ${duration(now - observedAt)} ago` : "no traffic yet",
    windows: [window("5h", "5h"), week],
  };
}

async function chatgptItems(credential) {
  if (credential?.type !== "oauth") return undefined;
  const usage = await getJson(CHATGPT_USAGE, {
    Authorization: `Bearer ${credential.access}`,
    "ChatGPT-Account-Id": credential.metadata?.accountID ?? "",
  });
  return { items: [{ id: "plan", label: (usage.plan_type ?? "plan").replaceAll("_", " "), windows: chatgptWindows(usage) }] };
}

async function chatgptProxyItems(proxy) {
  const accounts = proxy?.files.filter((file) => file.provider === "codex");
  if (!accounts?.length) return;
  const items = await Promise.all(accounts.map(async (account) => {
    const item = { id: account.name, label: account.email || account.label || account.name };
    try {
      if (!account.auth_index) throw new Error();
      const accountID = [account, account.metadata, account.attributes]
        .map((source) => source?.chatgpt_account_id ?? source?.chatgptAccountId ?? source?.id_token?.chatgpt_account_id)
        .find(Boolean);
      const header = { Authorization: "Bearer $TOKEN$" };
      if (accountID) header["ChatGPT-Account-Id"] = accountID;
      const result = await getJson(`${proxy.url}/api-call`, { ...proxy.headers, "Content-Type": "application/json" }, {
        method: "POST",
        body: JSON.stringify({ auth_index: account.auth_index, method: "GET", url: CHATGPT_USAGE, header }),
      });
      if (result.status_code !== 200) return { ...item, windows: [], detail: `Usage unavailable (HTTP ${result.status_code})` };
      const usage = typeof result.body === "string" ? JSON.parse(result.body) : result.body;
      return { ...item, windows: chatgptWindows(usage) };
    } catch {
      return { ...item, windows: [], detail: "Usage unavailable" };
    }
  }));
  return { items };
}

function chatgptWindows(usage) {
  const windows = [usage.rate_limit?.primary_window, usage.rate_limit?.secondary_window]
    .filter(Boolean)
    .map((window) => ({
      label: window.limit_window_seconds >= 86_400 ? "week" : `${Math.round(window.limit_window_seconds / 3600)}h`,
      windowSeconds: window.limit_window_seconds,
      percent: finiteOrNull(window.used_percent),
      resetsAt: finiteOrNull(window.reset_at * 1000),
      limited: window.used_percent >= 100,
    }));
  if (!windows.length) throw new Error("Usage unavailable");
  return windows;
}

async function opencodeItems(credential, now) {
  if (credential?.type !== "oauth") return undefined;
  const headers = { Authorization: `Bearer ${credential.access}` };
  const [csv, go] = await Promise.all([
    getJson("https://opencode.ai/console/api/v2/usage/export?range=30d", headers, { text: true }),
    getJson("https://opencode.ai/inference/go/v1/usage", headers).catch(() => undefined),
  ]);
  const spend = spendByRange(csv, credential.metadata?.accountID, now);
  const items = [
    { id: "spend", label: "spend", today: dollars(spend.today), detail: `today ${dollars(spend.today)} · 7d ${dollars(spend.week)} · 30d ${dollars(spend.month)}`, windows: [] },
  ];
  const goWindows = Object.entries(go?.usage ?? {}).map(([name, meter]) => {
    const label = { rolling: "5h", weekly: "week" }[name] ?? name;
    return {
      label,
      windowSeconds: WINDOW_SECONDS[label] ?? WINDOW_SECONDS.monthly,
      percent: meter.percent,
      resetsAt: Date.parse(meter.resetsAt),
      limited: meter.status === "rate-limited",
    };
  });
  if (goWindows.length) items.push({ id: "go", label: "Go", windows: goWindows });
  return { title: `OpenCode (${credential.metadata?.orgName ?? "console"})`, items };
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

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function dollars(amount) {
  return `$${amount.toFixed(2)}`;
}
