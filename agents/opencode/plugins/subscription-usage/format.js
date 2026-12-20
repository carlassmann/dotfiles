export function isRunning(window, now = Date.now()) {
  return Boolean(window.resetsAt) && window.resetsAt > now;
}

/** Percent of the window still available, or null when unknown. A window that has reset is full. */
export function percentLeft(window, now = Date.now()) {
  if (!window.resetsAt) return null;
  if (!isRunning(window, now)) return 100;
  if (window.limited) return 0;
  return window.percent === null ? null : Math.max(0, 100 - window.percent);
}

export function averageLeft(windows, now = Date.now()) {
  const known = windows.map((window) => percentLeft(window, now)).filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

export function usagePill(name, items, now = Date.now()) {
  const windows = items.flatMap((item) => item.windows);
  const labels = [...new Set(windows.map((window) => window.label))];
  const parts = [];
  let minimum = 100;
  for (const label of labels) {
    const left = averageLeft(windows.filter((window) => window.label === label), now);
    if (left === null) continue;
    minimum = Math.min(minimum, left);
    parts.push(`${label} ${Math.round(left)}%`);
  }
  if (!parts.length) return { label: `${name} usage unavailable`, tone: "warning" };
  const resets = windows.filter((window) => isRunning(window, now) && (percentLeft(window, now) ?? 100) < 100);
  const next = resets.sort((a, b) => a.resetsAt - b.resetsAt)[0];
  const reset = next ? ` · ↻ ${next.label} in ${duration(next.resetsAt - now)}` : "";
  const missing = items.some((item) => !item.windows.length || item.windows.some((window) => percentLeft(window, now) === null));
  const warning = missing || (items.length === 1 && windows.some((window) => isAheadOfPace(window, now)));
  return {
    label: `${name} left · ${parts.join(" · ")}${reset}${missing ? " · partial" : ""}`,
    ...(minimum <= 10 ? { tone: "danger" } : warning ? { tone: "warning" } : {}),
  };
}

/** Percent of the window's time still to go; usage left below this runs out before the reset. */
export function percentTimeLeft(window, now = Date.now()) {
  if (!isRunning(window, now) || !window.windowSeconds) return null;
  return Math.min(100, ((window.resetsAt - now) / (window.windowSeconds * 1000)) * 100);
}

/** True when usage outpaces the clock: less left than time left. */
export function isAheadOfPace(window, now = Date.now()) {
  const left = percentLeft(window, now);
  const timeLeft = percentTimeLeft(window, now);
  return left !== null && timeLeft !== null && left < timeLeft;
}

function accountWindow(item, window, now) {
  const left = percentLeft(window, now);
  const time = percentTimeLeft(window, now);
  const elapsed = window.windowSeconds * 1000 - (window.resetsAt - now);
  const early = time !== null && left !== null && left > 0 && left < time && elapsed >= 600_000
    ? window.resetsAt - now - elapsed * left / (100 - left)
    : 0;
  return {
    name: item.label,
    next: item.next === true,
    left,
    time,
    reset: isRunning(window, now) ? duration(window.resetsAt - now) : window.resetsAt ? "on next use" : null,
    forecast: early >= 60_000 ? `May run out ${duration(early)} early` : null,
  };
}

const planNames = { claude: "Claude pool", "chatgpt-proxy": "ChatGPT pool", chatgpt: "ChatGPT", opencode: "Go" };

export function dashboard(report, now = Date.now()) {
  return {
    generatedAt: report.generatedAt,
    sections: report.sections.map(({ id, title, items, error }) => {
      const windows = items.flatMap(item => item.windows);
      const groups = [...new Set(windows.map(w => w.label))].map(label => {
        const matching = windows.filter(w => w.label === label);
        const accounts = items.flatMap(item => item.windows.filter(w => w.label === label)
          .map(w => accountWindow(item, w, now)));
        const next = matching.filter(w => (percentLeft(w, now) ?? 100) < 100).sort((a,b) => a.resetsAt - b.resetsAt)[0];
        const known = accounts.filter(account => account.left !== null).length;
        const regain = next && matching.filter(w => w.resetsAt === next.resetsAt)
          .reduce((sum, w) => sum + 100 - (percentLeft(w, now) ?? 100), 0) / known;
        return {
          label, accounts, left: averageLeft(matching, now),
          regain: next && accounts.length > 1 ? `+${Math.round(regain)}% in ${duration(next.resetsAt - now)}` : null,
        };
      });
      const plans = id === "opencode" ? items.filter(item => item.id === "go") : items;
      return {
        id, title, error: error ?? null, groups,
        pill: usagePill(planNames[id] ?? title, plans, now),
        today: items.find(item => item.id === "spend")?.today ?? null,
        details: items.filter(item => !item.windows.length && item.detail).map(item => `${item.label} · ${item.detail}`),
        partial: items.some(item => item.id !== "spend" && (!item.windows.length || item.windows.some(w => percentLeft(w, now) === null))),
      };
    }),
  };
}

/** One-line text for a window, shared by the TUI and the desktop panel. */
export function windowText(window, now = Date.now()) {
  if (!window.resetsAt) return "unknown";
  if (!isRunning(window, now)) return "100% left, starts on next use";
  const left = percentLeft(window, now);
  const amount = window.limited ? "LIMIT" : left === null ? "? left" : `${Math.round(left)}% left`;
  const pace = isAheadOfPace(window, now) ? " · using faster than it resets" : "";
  return `${amount} · resets ${clock(window.resetsAt, now)} (in ${duration(window.resetsAt - now)})${pace}`;
}

export function formatReport(report, now = Date.now()) {
  return report.sections
    .map((section) => {
      if (section.error) return `${section.title}\n  ${section.error}`;
      const lines = section.items.map((item) => {
        const windows = item.windows.map((window) => `${window.label} ${windowText(window, now)}`);
        const parts = [...windows, item.detail].filter(Boolean).join("  |  ");
        return `${item.next ? "▶" : " "} ${item.label.padEnd(12)} ${parts}`;
      });
      const legend = section.id === "claude" ? " (▶ = next new session)" : "";
      return [`${section.title}${legend}`, ...lines].join("\n");
    })
    .join("\n\n");
}

export function clock(time, now = Date.now()) {
  const date = new Date(time);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  const hour = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return sameDay ? hour : `${date.toLocaleDateString([], { weekday: "short" })} ${hour}`;
}

export function duration(milliseconds) {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}
