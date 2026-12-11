export function isRunning(window, now = Date.now()) {
  return Boolean(window.resetsAt) && window.resetsAt > now;
}

/** Percent of the window still available, or null when unknown. A window that has reset is full. */
export function percentLeft(window, now = Date.now()) {
  if (!isRunning(window, now)) return 100;
  if (window.limited) return 0;
  return window.percent === null ? null : Math.max(0, 100 - window.percent);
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
