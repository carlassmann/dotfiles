import { createSignal, For, Show } from "solid-js";
import {
  ComposerPill,
  Plugin,
  Style,
  type ComposerPillTone,
  type ComposerPillView,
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
type UsageItem = { id: string; label: string; next?: boolean; detail?: string; today?: string; windows: UsageWindow[] };
type UsageSection = { id: string; title: string; error?: string; items: UsageItem[] };
type UsageReport = { generatedAt: number; sections: UsageSection[] };
type Segment = { id: string; label?: string; next?: boolean; window: UsageWindow };
type Card = { id: string; title: string; segments: Segment[] };

const REFRESH_MS = 60_000;
const CLOCK_TICK_MS = 30_000;
const WINDOW_TITLES: Record<string, string> = { "5h": "Session", week: "Weekly", monthly: "Monthly" };

export default Plugin.define({
  setup(ctx) {
    const [report, setReport] = createSignal<UsageReport>();
    const [error, setError] = createSignal<string>();
    const [now, setNow] = createSignal(Date.now());

    async function refresh(fresh = false) {
      try {
        setReport((await ctx.client.rpc(SubscriptionUsage).report({ fresh })) as UsageReport);
        setError(undefined);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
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

    function planPill(name: string, plan?: UsageItem): ComposerPillView {
      const windows = plan?.windows ?? [];
      const primary = windows.find((window) => window.label === "5h") ?? windows[0];
      if (!primary?.resetsAt) return { label: `${name} usage unavailable` };
      const reset = running(primary) ? ` · ${duration(primary.resetsAt - now())}` : "";
      const period = primary.label === "5h" ? "" : ` ${primary.label}`;
      return { label: `${name}${period} ${leftText(left(primary))} left${reset}`, tone: worstTone(windows) };
    }

    function providerPill(provider?: string): ComposerPillView {
      switch (provider) {
        case "openai":
          return planPill("ChatGPT", section("chatgpt")?.items.find((item) => item.id === "plan"));
        case "opencode-go":
          return planPill("Go", section("opencode")?.items.find((item) => item.id === "go"));
        case "opencode": {
          const today = section("opencode")?.items.find((item) => item.id === "spend")?.today;
          return { label: today ? `OpenCode ${today} today` : "OpenCode usage unavailable" };
        }
        case "claude-proxy": {
          const accounts = section("claude")?.items ?? [];
          if (accounts.length <= 1) return planPill("Claude", accounts[0]);
          // Routing priority predicts new sessions, not the account pinned to this one.
          const segments = accounts.flatMap((item) =>
            item.windows.filter((window) => window.label === "5h" && window.resetsAt).map((window) => ({ id: item.id, window })),
          );
          const percent = pooledLeft(segments);
          if (percent === null) return { label: "Claude pool usage unavailable" };
          const regain = nextRegain(segments);
          return {
            label: `Claude pool ${leftText(percent)} left${regain ? ` · ${regain.in}` : ""}`,
            tone: percent <= 10 ? "danger" : undefined,
          };
        }
        default:
          return { label: "Usage" };
      }
    }

    ctx.add(Style, css);

    ctx.add(ComposerPill, {
      id: "usage",
      show: ({ screen }): ComposerPillView | undefined => {
        const current = report();
        if (!current) return error() ? { label: "Usage unavailable", tone: "warning", run: () => void refresh(true) } : undefined;
        return { ...providerPill(screen.composer.model()?.providerID), title: "Subscription usage" };
      },
      menu: () => (
        <div class="subscription-usage">
          <UsageSections />
          <div class="subscription-usage__header">
            <span>{updatedText()}</span>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void refresh(true)}>
              Refresh
            </ctx.ui.Button>
          </div>
        </div>
      ),
    });

    const updatedText = () => (report() ? `Updated ${duration(now() - report()!.generatedAt)} ago` : "Loading…");

    function UsageSections() {
      return (
        <>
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
        </>
      );
    }

    function CardView(props: { card: Card }) {
      const regain = () => nextRegain(props.card.segments);
      return (
        <div class="subscription-usage__card">
          <div class="subscription-usage__heading">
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
          </div>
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
