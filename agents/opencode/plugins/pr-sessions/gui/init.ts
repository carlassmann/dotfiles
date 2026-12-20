import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

type Pull = {
  url: string;
  repo: string;
  number: number;
  title?: string;
  state?: string;
  draft?: boolean;
  conflict?: boolean;
  review?: string;
  ci?: string;
  checkedAt?: number;
  stale?: boolean;
};
type Tracked = { id: string; title: string; archived: boolean; autoArchive: boolean; pulls: Pull[] };
type Overview = { current: string; sessions: Tracked[] };
const weak = { color: "text-weak", size: 12 } as const;
const blocked = (p: Pull) =>
  p.state === "open" && (p.ci === "failed" || p.conflict || p.review === "CHANGES_REQUESTED");

function status(p: Pull) {
  const tags = [
    ui.badge({
      text: p.draft && p.state === "open" ? "Draft" : (p.state ?? "Unknown"),
      variant: p.state === "merged" ? "success" : p.state === "open" ? "accent" : "neutral",
    }),
  ];
  if (p.state === "open") {
    if (p.conflict) tags.push(ui.badge({ text: "Conflicts", variant: "danger" }));
    if (p.ci)
      tags.push(
        ui.badge({
          text: `CI ${p.ci}`,
          variant: p.ci === "failed" ? "danger" : p.ci === "passed" ? "success" : "subtle",
        }),
      );
    if (p.review === "CHANGES_REQUESTED") tags.push(ui.badge({ text: "Changes requested", variant: "warning" }));
    if (p.review === "REVIEW_REQUIRED") tags.push(ui.badge({ text: "Needs review" }));
    if (p.review === "APPROVED") tags.push(ui.badge({ text: "Approved", variant: "success" }));
  }
  if (p.stale) tags.push(ui.badge({ text: "Refresh failed", variant: "warning" }));
  return tags;
}

export default plugin.defineWindow((ctx) => {
  const { App, Server, Dialog, Tabs, System, Toast, Contracts } = ctx.services;
  const browser = Contracts.Use("browser");
  const changed = ctx.CreateSignal();
  let overview: Overview = { current: "", sessions: [] };
  let filter = "active";
  let focus = "";
  let loading = false;
  let error = "";
  let localFallback = false;
  let generation = 0;
  const saving = new Set<string>();
  const find = (id: string) => overview.sessions.find((s) => s.id === id);
  const routed = () => App.Route().sessionId;
  const forSession = (id: string) => (localFallback ? undefined : find(id === routed() ? overview.current : id));

  async function fetchOverview(server: string, sessionID: string | undefined, fresh: boolean) {
    const res = await Server.RpcAsync<Overview & { output?: Overview }>(
      "dotfiles.pr-sessions",
      "overview",
      sessionID ? { sessionID, fresh } : { fresh },
      { server },
    );
    const data = res.json?.output ?? res.json;
    if (!res.ok || !data?.sessions) throw new Error(res.error || "Could not load tracked pull requests");
    return data;
  }

  async function readOverview(target: string, sessionID: string | undefined, fresh: boolean) {
    try {
      return { data: await fetchOverview(target, sessionID, fresh), fallback: false };
    } catch (e) {
      if (!String(e).includes("Unknown RPC method")) throw e;
      // Server plugins register asynchronously, including on location changes.
      await task.wait(0.75);
      try {
        return { data: await fetchOverview(target, sessionID, fresh), fallback: false };
      } catch (retry) {
        if (target === "local" || !String(retry).includes("Unknown RPC method")) throw retry;
        return { data: await fetchOverview("local", undefined, false), fallback: true };
      }
    }
  }

  async function load(fresh = false) {
    const request = ++generation;
    const target = App.Route().server ?? ctx.services.Servers.Current() ?? "local";
    loading = true;
    changed.Fire();
    try {
      const { data, fallback } = await readOverview(target, routed(), fresh);
      if (request !== generation) return;
      if (fallback !== localFallback) {
        focus = "";
        filter = data.sessions.length && data.sessions.every((s) => s.archived) ? "archived" : "active";
      }
      localFallback = fallback;
      overview = data;
      error = "";
    } catch (e) {
      if (request === generation)
        error = String(e).includes("Unknown RPC method")
          ? "The PR plugin is unavailable on this server. Retry with Refresh."
          : String(e);
    } finally {
      if (request === generation) {
        loading = false;
        changed.Fire();
      }
    }
  }

  async function toggle(session: Tracked) {
    if (saving.has(session.id)) return;
    saving.add(session.id);
    changed.Fire();
    try {
      const result = await Server.RpcAsync("dotfiles.pr-sessions", "setAutoArchive", {
        sessionID: session.id,
        enabled: !session.autoArchive,
      });
      if (!result.ok) throw new Error(result.error || "Save failed");
      await load();
    } catch (e) {
      Toast.Error("Could not change auto-archive", String(e));
    } finally {
      saving.delete(session.id);
      changed.Fire();
    }
  }

  function open(session: Tracked, pull: Pull) {
    if (Dialog.IsOpen("pulls")) Dialog.Close();
    const pane = browser.Get();
    if (session.id === routed() && pane?.canOpen(session.id, pull.url)) pane.open(session.id, pull.url);
    else System.OpenExternal(pull.url);
  }

  function copy(pull: Pull) {
    System.CopyText(pull.url);
    Toast.Success(`Copied #${pull.number}`);
  }

  function show(id = "") {
    focus = id;
    filter = id
      ? "session"
      : overview.sessions.length && overview.sessions.every((s) => s.archived)
        ? "archived"
        : "active";
    Dialog.Open("pulls");
    void load();
  }

  ctx.AddTitlebarItem({
    id: "pulls",
    show() {
      const open = overview.sessions.flatMap((s) => (s.archived ? [] : s.pulls.filter((p) => p.state === "open")));
      const count = new Set(open.map((p) => p.url)).size;
      const alerts = new Set(open.filter(blocked).map((p) => p.url)).size;
      return {
        label: localFallback ? "Local PRs" : count ? `${count} open${alerts ? ` · ${alerts} blocked` : ""}` : "PRs",
        title: "Tracked pull requests",
        icon: alerts || error ? "warning" : "branch",
      };
    },
    run: () => show(),
  });
  ctx.AddComposerPill({
    id: "session-pulls",
    order: 10,
    show({ sessionId }) {
      const session = forSession(sessionId);
      if (!session) return;
      const pulls = session.pulls;
      const alerts = pulls.filter(blocked).length;
      const first = pulls[0];
      const label =
        pulls.length === 1
          ? `#${first.number} · ${first.state ?? "unknown"}${first.state === "open" && first.ci ? ` · CI ${first.ci}` : ""}`
          : `${pulls.length} PRs · ${pulls.filter((p) => p.state === "open").length} open`;
      const merged = pulls.every((p) => p.state === "merged");
      return {
        label: `${label}${alerts ? " · blocked" : ""}`,
        icon: alerts ? "warning" : merged ? "circle-check" : "branch",
        tone: alerts ? "danger" : merged ? "success" : undefined,
        title: "Session pull requests",
      };
    },
    run: ({ sessionId }) => show(forSession(sessionId)?.id),
  });
  ctx.AddMenuItem({
    id: "view-pulls",
    menu: "session.row",
    title: "Pull requests",
    icon: "branch",
    when: (id) => !!forSession(id),
    run: (id) => show(forSession(id)?.id),
  });
  ctx.AddMenuItem({
    id: "open-pull",
    menu: "session.row",
    title: "Open pull request",
    icon: "arrow-up-right",
    when: (id) => forSession(id)?.pulls.length === 1,
    run: (id) => {
      const session = forSession(id);
      if (session?.pulls.length === 1) open(session, session.pulls[0]);
    },
  });
  ctx.AddMenuItem({
    id: "copy-pull",
    menu: "session.row",
    title: "Copy PR URL",
    icon: "copy",
    when: (id) => forSession(id)?.pulls.length === 1,
    run: (id) => {
      const session = forSession(id);
      if (session?.pulls.length === 1) copy(session.pulls[0]);
    },
  });

  function card(session: Tracked, pulls: Pull[]) {
    return ui.col({ key: session.id, gap: 10, pad: 14, radius: 10, fill: "surface-1" }, [
      ui.row({ gap: 8, align: "center" }, [
        ui.text(session.title, { grow: 1, weight: "semibold", truncate: true, help: session.title }),
        session.archived && ui.badge({ text: "Archived" }),
        session.id !== routed() &&
          ui.button({
            text: "Go to session",
            size: "small",
            onPress: () => {
              Dialog.Close();
              Tabs.Open({ sessionId: session.id, server: localFallback ? "local" : server });
            },
          }),
      ]),
      ...pulls.map((p) =>
        ui.row({ key: p.url, gap: 8, align: "center" }, [
          ui.col({ grow: 1, gap: 5 }, [
            ui.text(`${p.repo} #${p.number}`, weak),
            ui.text(p.title ?? p.url, { wrap: true, weight: "medium" }),
            ui.row({ gap: 5, wrap: true, align: "center" }, [
              ...status(p),
              p.checkedAt && p.state !== "merged"
                ? ui.text(`${Math.max(0, Math.floor((Date.now() - p.checkedAt) / 60000))}m ago`, weak)
                : null,
            ]),
          ]),
          ui.button({ icon: "copy", label: "Copy PR URL", variant: "ghost", onPress: () => copy(p) }),
          ui.button({ icon: "arrow-up-right", label: "Open pull request", onPress: () => open(session, p) }),
        ]),
      ),
      !localFallback &&
        !session.archived &&
        ui.row({ gap: 8, align: "center" }, [
          ui.switch({
            checked: session.autoArchive,
            disabled: saving.has(session.id),
            label: "Auto-archive",
            onChange: () => void toggle(session),
          }),
          ui.text("Archive when all PRs are done and at least one merged", { ...weak, wrap: true }),
        ]),
    ]);
  }

  ctx.AddDialog({
    id: "pulls",
    title: "Pull requests",
    size: "large",
    render: (view) =>
      view.Memo("pulls", `${changed.Version()}:${filter}:${focus}`, () => {
        const rows = overview.sessions
          .filter((s) => (filter === "session" ? s.id === focus : s.archived === (filter === "archived")))
          .map((s) => ({ session: s, pulls: filter === "blocked" ? s.pulls.filter(blocked) : s.pulls }))
          .filter((row) => row.pulls.length)
          .sort((a, b) => Number(b.pulls.some(blocked)) - Number(a.pulls.some(blocked)));
        return ui.col({ gap: 14, pad: 16 }, [
          ui.row({ gap: 10, align: "center" }, [
            ui.segmented({
              value: filter,
              showLabels: true,
              items: [
                ...(focus ? [{ id: "session", label: "This session" }] : []),
                { id: "active", label: "Active" },
                { id: "blocked", label: "Blocked" },
                { id: "archived", label: "Archived" },
              ],
              onChange: (e) => {
                filter = e.value ?? "active";
                changed.Fire();
              },
            }),
            ui.spacer(),
            ui.button({ text: "Refresh", icon: "refresh", loading, onPress: () => void load(true) }),
          ]),
          localFallback &&
            ui.text("Showing local PRs. The selected server has no PR overview.", { ...weak, wrap: true }),
          error && ui.text(error, { color: "status-danger", wrap: true }),
          !rows.length &&
            !error &&
            ui.text(
              loading ? "Loading…" : filter === "blocked" ? "No active PRs are blocked." : "No tracked PRs here.",
              weak,
            ),
          ui.col(
            { gap: 12, scrollY: true, maxH: 460 },
            rows.map((row) => card(row.session, row.pulls)),
          ),
        ]);
      }),
  });

  let server = App.Route().server;
  App.RouteChanged.Connect((route) => {
    if (route.server !== server) {
      server = route.server;
      localFallback = false;
      overview = { current: "", sessions: [] };
      focus = "";
      filter = "active";
    }
    void load();
  });
  let pending: number | undefined;
  Server.OnEvent("rpc.dotfiles.pr-sessions.updated").Connect(() => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      if (!loading) void load();
    }, 500);
  });
  setInterval(() => {
    if (!loading) void load();
  }, 60000);
  task.spawn(load);
});
