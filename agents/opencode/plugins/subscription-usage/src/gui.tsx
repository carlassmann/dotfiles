import { createSignal, For, Show } from "solid-js";
import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Plugin,
  Style,
  type ComposerPillRow,
  type ComposerPillTone,
  type ComposerPillView,
  type PanelTab,
} from "@opencode/plugin/gui";
import { SubscriptionUsage } from "../rpc.js";
import { duration, isAheadOfPace, isRunning, percentLeft, percentTimeLeft } from "../format.js";
import css from "./gui.css?inline";

type UsageWindow = {
  label: string;
  windowSeconds: number;
  percent: number | null;
  resetsAt: number | null;
  limited: boolean;
};
type UsageItem = { id: string; label: string; next?: boolean; detail?: string; windows: UsageWindow[] };
type UsageSection = { id: string; title: string; error?: string; items: UsageItem[] };
type UsageReport = { generatedAt: number; sections: UsageSection[] };
type Segment = { id: string; label?: string; next?: boolean; window: UsageWindow };
type Card = { id: string; title: string; segments: Segment[] };

const REFRESH_MS = 60_000;
const CLOCK_TICK_MS = 30_000;
const PANEL_TAB = "main";
const WINDOW_TITLES: Record<string, string> = { "5h": "Session", week: "Weekly", monthly: "Monthly" };

export default Plugin.define({
  setup(ctx) {
    const [report, setReport] = createSignal<UsageReport>();
    const [error, setError] = createSignal<string>();
    const [now, setNow] = createSignal(Date.now());
    const panelKey = `${ctx.id}:${PANEL_TAB}`;

    async function refresh(fresh = false) {
      try {
        setReport((await ctx.client.rpc(SubscriptionUsage).report({ fresh })) as UsageReport);
        setError(undefined);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    }

    function openPanel() {
      const session = ctx.sessions.current();
      if (session) ctx.layout.open(panelKey, session, { tab: "select", background: true });
    }

    const left = (window: UsageWindow) => percentLeft(window, now()) as number | null;
    const timeLeft = (window: UsageWindow) => percentTimeLeft(window, now()) as number | null;
    const running = (window: UsageWindow) => isRunning(window, now()) as boolean;
    const aheadOfPace = (window: UsageWindow) => isAheadOfPace(window, now()) as boolean;
    const leftText = (percent: number | null) => (percent === null ? "?" : `${Math.round(percent)}%`);
    const tone = (window: UsageWindow): ComposerPillTone | undefined => {
      const percent = left(window);
      if (percent !== null && percent <= 10) return "danger";
      return aheadOfPace(window) ? "warning" : undefined;
    };
    const worstTone = (windows: UsageWindow[]) => {
      const tones = windows.map(tone);
      return tones.includes("danger") ? "danger" : tones.includes("warning") ? "warning" : undefined;
    };
    const section = (id: string) => report()?.sections.find((candidate) => candidate.id === id);

    // Claude groups its accounts per window, like T3; every other plan gets one card per window.
    function cards(current: UsageSection): Card[] {
      if (current.id !== "claude") {
        return current.items.flatMap((item) =>
          item.windows.map((window) => ({
            id: `${item.id}:${window.label}`,
            title: `${item.label} · ${WINDOW_TITLES[window.label] ?? window.label}`,
            segments: [{ id: item.id, window }],
          })),
        );
      }
      const labels = [...new Set(current.items.flatMap((item) => item.windows.map((window) => window.label)))];
      return labels.map((label) => ({
        id: label,
        title: WINDOW_TITLES[label] ?? label,
        segments: current.items.flatMap((item) =>
          item.windows
            .filter((window) => window.label === label)
            .map((window) => ({ id: item.id, label: item.label, next: item.next, window })),
        ),
      }));
    }

    function pooledLeft(segments: Segment[]) {
      const known = segments.map((segment) => left(segment.window)).filter((percent) => percent !== null);
      return known.length ? known.reduce((sum, percent) => sum + percent, 0) / known.length : null;
    }

    function nextRegain(segments: Segment[]) {
      const soonest = segments
        .filter((segment) => running(segment.window))
        .sort((a, b) => a.window.resetsAt! - b.window.resetsAt!)[0];
      const percent = soonest && left(soonest.window);
      if (!soonest || percent === null || percent >= 100) return undefined;
      return { percent: (100 - percent) / segments.length, in: duration(soonest.window.resetsAt! - now()) };
    }

    function claudePillLabel(account: UsageItem) {
      const session = account.windows.find((window) => window.label === "5h");
      if (!session) return "Claude";
      if (!running(session)) return "Claude 100% left";
      return `Claude ${leftText(left(session))} left · ${duration(session.resetsAt! - now())}`;
    }

    function itemRow(sectionID: string, item: UsageItem): ComposerPillRow {
      const windows = item.windows.map((window) => `${window.label} ${leftText(left(window))}`);
      const amounts = windows.length ? `${windows.join(" · ")} left` : undefined;
      return {
        id: `${sectionID}:${item.id}`,
        label: `${item.next ? "▶ " : ""}${sectionID === "claude" ? item.label : `${section(sectionID)?.title}: ${item.label}`}`,
        detail: [amounts, sectionID === "opencode" ? item.detail : undefined].filter(Boolean).join(" · "),
        tone: worstTone(item.windows),
        run: openPanel,
      };
    }

    ctx.add(Style, css);

    ctx.add(ComposerPill, {
      id: "usage",
      show: (): ComposerPillView | undefined => {
        const current = report();
        if (!current) return error() ? { label: "Usage unavailable", tone: "warning", run: () => void refresh(true) } : undefined;
        const claude = section("claude");
        const next = claude?.items.find((item) => item.next) ?? claude?.items[0];
        const rows = current.sections.flatMap((candidate) => candidate.items.map((item) => itemRow(candidate.id, item)));
        rows.push({ id: "open", label: "Open usage panel", icon: "status", run: openPanel });
        return {
          label: next ? claudePillLabel(next) : "Usage",
          tone: next ? worstTone(next.windows) : undefined,
          title: `Subscription usage · updated ${duration(now() - current.generatedAt)} ago`,
          rows,
        };
      },
    });

    const tab: PanelTab = { id: PANEL_TAB, title: "Usage", closable: "compact" };
    ctx.add(Panel, {
      id: PANEL_TAB,
      region: "side",
      width: 420,
      list: (input) => (input.open.includes(PANEL_TAB) ? [tab] : []),
      render: () => <UsagePanel />,
    });

    ctx.add(MenuItem, (): MenuItem => ({ menu: "session.panel", id: "open", title: "Subscription usage", icon: "status", run: openPanel }));

    ctx.add(Command, () => ({
      id: "open",
      title: "Show subscription usage",
      keywords: "quota limits claude chatgpt usage",
      slash: { name: "subs" },
      run: () => {
        openPanel();
        void refresh(true);
      },
    }));

    function UsagePanel() {
      return (
        <div class="subscription-usage">
          <div class="subscription-usage__header">
            <span>{report() ? `Updated ${duration(now() - report()!.generatedAt)} ago` : "Loading…"}</span>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void refresh(true)}>
              Refresh
            </ctx.ui.Button>
          </div>
          <Show when={error()}>{(message) => <p class="subscription-usage__error">{message()}</p>}</Show>
          <For each={report()?.sections ?? []}>
            {(current) => (
              <section>
                <h3>{current.title}</h3>
                <Show when={current.error}>{(message) => <p class="subscription-usage__error">{message()}</p>}</Show>
                <For each={cards(current)}>{(card) => <CardView card={card} />}</For>
                <For each={current.items.filter((item) => item.detail && !item.windows.length)}>
                  {(item) => (
                    <div class="subscription-usage__card">
                      <div class="subscription-usage__title">{item.label}</div>
                      <div class="subscription-usage__detail">{item.detail}</div>
                    </div>
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
      );
    }

    function CardView(props: { card: Card }) {
      const regain = () => nextRegain(props.card.segments);
      return (
        <div class="subscription-usage__card">
          <div class="subscription-usage__title">{props.card.title}</div>
          <div class="subscription-usage__total">
            <strong>{leftText(pooledLeft(props.card.segments))}</strong>
            <span>left</span>
          </div>
          <Show when={regain()}>
            {(next) => (
              <div class="subscription-usage__detail">
                ↻ +{Math.round(next().percent)}% in {next().in}
              </div>
            )}
          </Show>
          <div class="subscription-usage__segments">
            <For each={props.card.segments}>{(segment) => <SegmentView segment={segment} />}</For>
          </div>
        </div>
      );
    }

    function SegmentView(props: { segment: Segment }) {
      const window = () => props.segment.window;
      return (
        <div class="subscription-usage__segment" data-tone={tone(window())}>
          <div class="subscription-usage__bar">
            <div class="subscription-usage__fill" style={{ width: `${left(window()) ?? 0}%` }} />
            <Show when={timeLeft(window())}>
              {(percent) => <div class="subscription-usage__marker" style={{ left: `${percent()}%` }} />}
            </Show>
            <span class="subscription-usage__amount">{leftText(left(window()))}</span>
          </div>
          <div class="subscription-usage__caption">
            <span class="subscription-usage__name">
              {props.segment.label}
              <Show when={props.segment.next}> ▶</Show>
            </span>
            <Show when={running(window())}>
              <span>↻ {duration(window().resetsAt! - now())}</span>
            </Show>
          </div>
        </div>
      );
    }

    void refresh();
    const refreshTimer = setInterval(() => void refresh(), REFRESH_MS);
    const clockTimer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => {
      clearInterval(refreshTimer);
      clearInterval(clockTimer);
    };
  },
});
