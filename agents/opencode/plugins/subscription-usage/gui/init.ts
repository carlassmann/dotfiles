import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

type Account = {
  name: string;
  next: boolean;
  left: number | null;
  time: number | null;
  reset: string | null;
  forecast: string | null;
};
type Group = { label: string; left: number | null; regain: string | null; accounts: Account[] };
type Section = {
  id: string;
  title: string;
  error: string | null;
  groups: Group[];
  today: string | null;
  details: string[];
  partial: boolean;
  pill?: { label: string; tone?: Tone };
};
type Report = { generatedAt: number; sections: Section[] };

const providers: Record<string, string> = {
  "claude-proxy": "claude",
  "chatgpt-proxy": "chatgpt-proxy",
  openai: "chatgpt",
  "opencode-go": "opencode",
  opencode: "opencode",
};
const weak = { color: "text-weak", size: 12 } as const;
const percent = (n: number | null) => (n === null ? "Unknown" : `${Math.round(n)}%`);

function providerColor(id: string, dark: boolean): Color {
  if (id === "claude") return dark ? "#E39170" : "#C15F3C";
  if (id === "chatgpt" || id === "chatgpt-proxy") return dark ? "#19C39B" : "#00866A";
  if (id === "opencode") return "text-strong";
  return "accent";
}

function quotaBar(left: number, color: Color) {
  const width = Math.min(100, Math.max(0, left));
  return ui.row({ w: "full", h: 6, radius: 3, fill: "surface-3", role: "img", label: `${percent(left)} quota left` }, [
    width > 0 && ui.box({ w: `${width}%`, h: 6, radius: 3, fill: color }),
  ]);
}

function summary(section: Section, provider: string) {
  if (provider === "opencode") return section.today ? `${section.today} today` : "";
  return section.groups.map((g) => `${g.label} ${percent(g.left)}`).join(" · ");
}

function accountRow(account: Account, color: Color) {
  const { left, time } = account;
  const ahead = left !== null && time !== null && left < time;
  const tone = left !== null && left <= 10 ? "danger" : ahead ? "warning" : "accent";
  return ui.row({ gap: 10, align: "center" }, [
    ui.text(account.name, { w: "26%", truncate: true, help: account.name }),
    account.next && ui.badge({ text: "Next", variant: "accent" }),
    ui.col({ grow: 1, gap: 2 }, [
      left !== null && quotaBar(left, color),
      time !== null &&
        ui.progressBar({
          value: time,
          max: 100,
          height: 2,
          tone: "neutral",
          label: "Time left",
          help: `${percent(time)} time left`,
        }),
      ahead &&
        ui.text(left === 0 ? "Limit reached" : (account.forecast ?? "Above pace"), {
          size: 11,
          color: tone === "danger" ? "status-danger" : "status-warning",
          wrap: true,
        }),
    ]),
    ui.text(percent(left), {
      w: 60,
      tabular: true,
      weight: "medium",
      textAlign: "end",
      color: tone === "danger" ? "status-danger" : ahead ? "status-warning" : "text-base",
    }),
    ui.text(account.reset ? `↻ ${account.reset}` : "No reset data", { ...weak, w: 92, tabular: true }),
  ]);
}

export default plugin.defineWindow((ctx) => {
  const { Server, Dialog, App, Models, Composer } = ctx.services;
  const changed = ctx.CreateSignal();
  const history = new Map<string, number[]>();
  let report: Report | undefined;
  let loading = false;
  let error = "";
  let generation = 0;
  const provider = () => Composer.Model()?.providerId ?? "";
  const active = () => report?.sections.find((s) => s.id === providers[provider()]);

  function badges() {
    Models.SetBadges(
      Models.List().flatMap(({ providerId, modelId }) => {
        const section = report?.sections.find((s) => s.id === providers[providerId]);
        if (!section || section.error || providerId === "opencode") return [];
        const label = summary(section, providerId);
        return label
          ? [
              {
                providerId,
                modelId,
                label: `${label} left${section.partial ? " · partial" : ""}`,
                critical: section.groups.some((g) => g.left !== null && g.left <= 10),
              },
            ]
          : [];
      }),
    );
  }

  async function refresh(fresh = false) {
    if (loading) return;
    const request = ++generation;
    loading = true;
    changed.Fire();
    try {
      const res = await Server.RpcAsync<Report & { output?: Report }>("dotfiles.subscription-usage", "dashboard", {
        fresh,
      });
      if (request !== generation) return;
      const next = res.json?.output ?? res.json;
      if (!res.ok || !next?.sections) throw new Error(res.error || "Usage unavailable");
      if (next.generatedAt !== report?.generatedAt) {
        for (const section of next.sections)
          for (const group of section.groups) {
            if (group.left === null) continue;
            const key = `${section.id}:${group.label}`;
            history.set(key, [...(history.get(key) ?? []).slice(-59), group.left]);
          }
      }
      report = next;
      error = "";
      badges();
    } catch (e) {
      if (request === generation) error = String(e);
    } finally {
      if (request === generation) {
        loading = false;
        changed.Fire();
      }
    }
  }

  ctx.AddComposerPill({
    id: "usage",
    order: 11,
    show() {
      const current = active();
      const pill =
        provider() === "opencode"
          ? { label: current?.today ? `OpenCode ${current.today} today` : "OpenCode usage unavailable" }
          : current?.pill;
      const label = pill?.label || (current && summary(current, provider())) || "Usage";
      const tone = pill?.tone ?? (error || current?.error || current?.partial ? "warning" : undefined);
      return {
        label: error ? (report ? `${label} · stale` : "Usage unavailable") : label,
        tone,
        icon: tone ? "warning" : "clock",
        title: "Subscription usage · remaining quota",
      };
    },
    run() {
      Dialog.Open("usage");
      void refresh();
    },
  });

  ctx.AddDialog({
    id: "usage",
    title: "Subscription usage",
    size: "large",
    render: (view) =>
      view.Memo("usage", `${changed.Version()}:${provider()}:${view.dark}`, () => {
        const sections = report?.sections ?? [];
        const current = active();
        const ordered = current ? [current, ...sections.filter((s) => s !== current)] : sections;
        return ui.col({ pad: 14, gap: 10 }, [
          ui.row({ align: "center", gap: 8 }, [
            ui.text("Quota left · thin bar shows time left", { ...weak, grow: 1 }),
            report &&
              ui.text(`Updated ${Math.max(0, Math.floor((Date.now() - report.generatedAt) / 60000))}m ago`, weak),
            ui.button({ icon: "refresh", label: "Refresh usage", loading, onPress: () => void refresh(true) }),
          ]),
          error && ui.text(error, { color: "status-danger", wrap: true }),
          !sections.length && !error && ui.text(loading ? "Loading…" : "No plans available", weak),
          ui.col(
            { gap: 14, maxH: 490, scrollY: true },
            ordered.map((section) =>
              ui.col({ key: section.id, gap: 6 }, [
                ui.row({ gap: 8, align: "center" }, [
                  ui.text(section.title, { weight: "semibold" }),
                  section === current && ui.badge({ text: "Selected", variant: "accent" }),
                  section.partial && ui.badge({ text: "Partial", variant: "warning" }),
                ]),
                section.error &&
                  ui.text(
                    section.error.includes("HTTP 401")
                      ? "Sign in again to refresh this plan (HTTP 401)."
                      : section.error,
                    { color: "status-danger", wrap: true },
                  ),
                ...section.details.map((detail) => ui.text(detail, { wrap: true })),
                ...section.groups.map((group) => {
                  const color = providerColor(section.id, view.dark);
                  const values = history.get(`${section.id}:${group.label}`) ?? [];
                  return ui.col({ gap: 6, pad: 10, radius: 8, fill: "surface-1" }, [
                    ui.row({ gap: 10, align: "center" }, [
                      ui.text(`${group.label} · ${percent(group.left)} left`, { weight: "semibold", grow: 1 }),
                      group.regain && ui.text(group.regain, weak),
                      values.length > 1 &&
                        ui.chart({
                          kind: "sparkline",
                          w: 86,
                          height: 24,
                          range: [0, 100],
                          series: [{ values, color }],
                          help: `Remaining quota · last ${values.length} samples`,
                        }),
                    ]),
                    ...group.accounts.map((account) => accountRow(account, color)),
                  ]);
                }),
              ]),
            ),
          ),
        ]);
      }),
  });

  let server = App.Route().server;
  App.RouteChanged.Connect((route) => {
    if (route.server !== server) {
      server = route.server;
      history.clear();
      report = undefined;
      loading = false;
      Models.SetBadges([]);
      void refresh();
    }
    changed.Fire();
  });
  Composer.PickerChanged.Connect(() => changed.Fire());
  Models.Changed.Connect(badges);
  setInterval(() => void refresh(), 60_000);
  task.spawn(refresh);
});
