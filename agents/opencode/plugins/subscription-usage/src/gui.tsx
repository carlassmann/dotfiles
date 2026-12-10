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
import { duration, windowText } from "../format.js";
import css from "./gui.css?inline";

type UsageWindow = { label: string; percent: number | null; resetsAt: number | null; limited: boolean };
type UsageItem = { id: string; label: string; next?: boolean; detail?: string; windows: UsageWindow[] };
type UsageSection = { id: string; title: string; error?: string; items: UsageItem[] };
type UsageReport = { generatedAt: number; sections: UsageSection[] };

const REFRESH_MS = 60_000;
const CLOCK_TICK_MS = 30_000;
const PANEL_TAB = "main";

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

    const isActive = (window: UsageWindow) => window.resetsAt !== null && window.resetsAt > now();
    const usedPercent = (window: UsageWindow) => (window.limited ? 100 : isActive(window) ? (window.percent ?? 0) : 0);
    const tone = (percent: number): ComposerPillTone | undefined =>
      percent >= 90 ? "danger" : percent >= 70 ? "warning" : undefined;
    const section = (id: string) => report()?.sections.find((candidate) => candidate.id === id);

    function claudePillLabel(account: UsageItem) {
      const session = account.windows.find((window) => window.label === "5h");
      if (!session || !isActive(session)) return "Claude idle";
      return `Claude ${Math.round(usedPercent(session))}% · ${duration(session.resetsAt! - now())}`;
    }

    function itemRow(sectionID: string, item: UsageItem): ComposerPillRow {
      const windows = item.windows.map((window) =>
        isActive(window) ? `${window.label} ${window.limited ? "LIMIT" : `${Math.round(window.percent ?? 0)}%`}` : `${window.label} –`,
      );
      return {
        id: `${sectionID}:${item.id}`,
        label: `${item.next ? "▶ " : ""}${sectionID === "claude" ? item.label : `${section(sectionID)?.title}: ${item.label}`}`,
        detail: [...windows, sectionID === "opencode" ? item.detail : undefined].filter(Boolean).join(" · "),
        tone: tone(Math.max(0, ...item.windows.map(usedPercent))),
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
          tone: next ? tone(Math.max(...next.windows.map(usedPercent))) : undefined,
          title: `Subscription usage · updated ${duration(now() - current.generatedAt)} ago`,
          rows,
        };
      },
    });

    const tab: PanelTab = { id: PANEL_TAB, title: "Usage", closable: "compact" };
    ctx.add(Panel, {
      id: PANEL_TAB,
      region: "side",
      width: "narrow",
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
                <For each={current.items}>{(item) => <UsageItemView item={item} />}</For>
              </section>
            )}
          </For>
        </div>
      );
    }

    function UsageItemView(props: { item: UsageItem }) {
      return (
        <div class="subscription-usage__item" data-next={props.item.next ? "" : undefined}>
          <div class="subscription-usage__label">
            <span>{props.item.label}</span>
            <Show when={props.item.next}>
              <span class="subscription-usage__badge">next</span>
            </Show>
          </div>
          <For each={props.item.windows}>
            {(window) => (
              <div class="subscription-usage__window">
                <span class="subscription-usage__window-label">{window.label}</span>
                <div class="subscription-usage__bar" data-tone={tone(usedPercent(window))}>
                  <div style={{ width: `${Math.min(100, usedPercent(window))}%` }} />
                </div>
                <span class="subscription-usage__window-text">{windowText(window, now())}</span>
              </div>
            )}
          </For>
          <Show when={props.item.detail}>
            <div class="subscription-usage__detail">{props.item.detail}</div>
          </Show>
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
