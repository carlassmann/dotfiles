/** One-line text for a window, shared by the TUI and the desktop panel. */
export function windowText({ percent, resetsAt, limited }, now = Date.now()) {
  if (!resetsAt) return "unknown";
  if (resetsAt <= now) return "reset, starts on next use";
  const used = limited ? "LIMIT" : percent === null ? "?" : `${Math.round(percent)}%`;
  return `${used} · resets ${clock(resetsAt, now)} (in ${duration(resetsAt - now)})`;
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
  if (hours < 48) return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}
