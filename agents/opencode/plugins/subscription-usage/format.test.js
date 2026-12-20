import { expect, test } from "bun:test";
import { dashboard } from "./format.js";

const now = 100000000;
const hour = 3600000;
const window = { label: "5h", windowSeconds: 18000, resetsAt: now + 3 * hour, percent: 80 };

test("composer pill includes the remaining pool and next reset", () => {
  const items = [{ label: "A", windows: [window] }, { label: "B", windows: [{ ...window, percent: 20 }] }];
  const { sections } = dashboard({ generatedAt: now, sections: [{ id: "claude", title: "Claude", items }] }, now);
  expect(sections[0].pill).toEqual({ label: "Claude pool left · 5h 50% · ↻ 5h in 3h00m" });
});

function group(...windows) {
  const items = windows.map((w, index) => ({ label: `account ${index}`, windows: [w] }));
  const report = { generatedAt: now, sections: [{ id: "claude", title: "Claude", items }] };
  const result = dashboard(report, now);
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  return result.sections[0].groups[0];
}

test("projects using elapsed time and groups simultaneous resets, excluding unknown quotas", () => {
  const result = group(window, { ...window, percent: 20 }, { ...window, percent: null });
  expect(result.left).toBe(50);
  expect(result.regain).toBe("+50% in 3h00m");
  expect(result.accounts[0].forecast).toBe("May run out 2h30m early");
  expect(result.accounts[1].forecast).toBeNull();
  expect(result.accounts[2].left).toBeNull();
});

test("reset, limited and newly started windows never show speculative forecasts", () => {
  const { accounts } = group(
    { ...window, resetsAt: now },
    { ...window, limited: true },
    { ...window, resetsAt: now + 5 * hour },
  );
  expect(accounts.map((a) => a.left)).toEqual([100, 0, 20]);
  expect(accounts.every((a) => a.forecast === null)).toBe(true);
});
