import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin";
import { PullSessions } from "./rpc.js";
import { branchPullURLs, fetchPull, opensPullRequest, pullFromURL, pullsOpenedInMessages, pullURLs, shouldArchive } from "./pulls.js";

const run = promisify(execFile);
const STATE_FILE = join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "opencode/pr-sessions.json");
const POLL_MS = 5 * 60_000;
const FIRST_POLL_MS = 30_000;
const AUTO_ARCHIVE_KEY = "prAutoArchive";

// The server loads a plugin once per location; one tracker serves them all so sessions are polled once.
const trackerKey = Symbol.for("dotfiles.pr-sessions.v4");

export default Plugin.define({
  id: "dotfiles.pr-sessions",
  async setup(ctx) {
    const tracker = (globalThis[trackerKey] ??= createTracker());
    const registration = await ctx.rpc.register(PullSessions, {
      overview: input => tracker.overview(ctx, input),
      pulls: async (input) => tracker.view(ctx, String(input.sessionID)),
      setAutoArchive: async (input) => {
        await tracker.setAutoArchive(ctx, String(input.sessionID), input.enabled === true);
        return {};
      },
    });
    return tracker.attach(ctx, registration);
  },
});

function createTracker() {
  /** @type {{ sessions: Record<string, { pulls: string[], backfilled?: boolean, archivedAt?: number }>, pulls: Record<string, import("./pulls.js").Pull> }} */
  let state = { sessions: {}, pulls: {} };
  const loaded = readFile(STATE_FILE, "utf8")
    .then((text) => (state = { sessions: {}, pulls: {}, ...JSON.parse(text) }))
    .catch(() => {});
  const instances = new Map();
  const pendingCalls = new Map();
  let timer;
  let polling;
  let saving = Promise.resolve();

  const anyInstance = () => instances.values().next().value;

  function save() {
    saving = saving.catch(() => {}).then(async () => {
      await mkdir(dirname(STATE_FILE), { recursive: true });
      await writeFile(`${STATE_FILE}.tmp`, JSON.stringify(state));
      await rename(`${STATE_FILE}.tmp`, STATE_FILE);
    });
    return saving;
  }

  function notify(sessionID) {
    anyInstance()?.registration.events.emit("updated", { sessionID }).catch(() => {});
  }

  async function rootOf(ctx, sessionID) {
    let session = await ctx.session.get({ sessionID });
    while (session.parentID) session = await ctx.session.get({ sessionID: session.parentID });
    return session;
  }

  async function refreshPull(url) {
    const known = state.pulls[url] ?? pullFromURL(url);
    if (known.state === "merged") return known;
    try {
      state.pulls[url] = { ...known, ...(await fetchPull(url)), stale: false, checkedAt: Date.now() };
    } catch {
      state.pulls[url] = { ...known, stale: true };
    }
    return state.pulls[url];
  }

  async function addPulls(rootID, urls) {
    const entry = (state.sessions[rootID] ??= { pulls: [] });
    const fresh = urls.filter((url) => !entry.pulls.includes(url));
    if (!fresh.length) return false;
    entry.pulls.push(...fresh);
    // A new pull request makes the session eligible for archiving again, even if it was restored.
    delete entry.archivedAt;
    await Promise.all(fresh.map(refreshPull));
    return true;
  }

  // History before the plugin existed: the message API holds every tool call, the plugin API only the context window.
  async function backfill(ctx, root, sessions) {
    const family = sessions.filter((session) => session.id === root.id || rootIDs.get(session.id) === root.id);
    const urls = [];
    for (const session of family) urls.push(...pullsOpenedInMessages(await allAssistantMessages(session.id)));
    await addPulls(root.id, urls);
    state.sessions[root.id] = { ...(state.sessions[root.id] ?? { pulls: [] }), backfilled: true };
  }

  const rootIDs = new Map();

  async function listSessions(ctx) {
    const sessions = [];
    let cursor;
    do {
      const page = await ctx.session.list({ archived: false, limit: 200, ...(cursor ? { cursor } : {}) });
      sessions.push(...page.data);
      cursor = page.cursor?.next;
    } while (cursor);
    const byID = new Map(sessions.map((session) => [session.id, session]));
    for (const session of sessions) {
      let root = session;
      while (root.parentID && byID.has(root.parentID)) root = byID.get(root.parentID);
      rootIDs.set(session.id, root.id);
    }
    return sessions;
  }

  async function poll() {
    const ctx = anyInstance()?.ctx;
    if (!ctx) return;
    await loaded;
    const sessions = await listSessions(ctx);
    const roots = sessions.filter((session) => !session.parentID);
    const directoryUse = new Map();
    for (const root of roots) directoryUse.set(root.location?.directory, (directoryUse.get(root.location?.directory) ?? 0) + 1);

    for (const root of roots) {
      const before = state.sessions[root.id]?.pulls.map(url => state.pulls[url]);
      if (!state.sessions[root.id]?.backfilled) await backfill(ctx, root, sessions).catch(() => {});
      // A checkout shared by several sessions can't tell whose branch PR it is.
      const directory = root.location?.directory;
      if (!state.sessions[root.id]?.pulls.length && directory && directoryUse.get(directory) === 1) {
        await addPulls(root.id, await branchPullURLs(directory).catch(() => []));
      }
      const entry = state.sessions[root.id];
      if (!entry?.pulls.length) continue;
      const pulls = await Promise.all(entry.pulls.map(refreshPull));
      if (await archiveIfDone(ctx, root, entry, pulls)) continue;
      if (pulls.some((pull, i) => pull !== before?.[i])) notify(root.id);
    }
    await save();
  }

  async function archiveIfDone(ctx, root, entry, pulls) {
    const busy = (root.time?.busy ?? 0) > (root.time?.idle ?? 0);
    if (entry.archivedAt || busy || root.metadata?.[AUTO_ARCHIVE_KEY] === false || !shouldArchive(pulls)) return false;
    await ctx.session.update({ sessionID: root.id, archived: true });
    entry.archivedAt = Date.now();
    notify(root.id);
    return true;
  }

  function schedulePolls() {
    if (timer) return;
    const tick = () => {
      polling ??= poll()
        .catch((error) => console.error("pr-sessions poll failed", error))
        .finally(() => (polling = undefined));
    };
    const first = setTimeout(tick, FIRST_POLL_MS);
    const every = setInterval(tick, POLL_MS);
    timer = () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }

  function watchToolCalls(ctx) {
    const controller = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: ["session.tool.called", "session.tool.success"],
        signal: controller.signal,
      })) {
        await onToolEvent(ctx, event).catch(() => {});
      }
    })().catch(() => {});
    return () => controller.abort();
  }

  async function onToolEvent(ctx, event) {
    const { id, sessionID } = event.data;
    if (event.type === "session.tool.called") {
      if (opensPullRequest(event.data.name, event.data.input)) pendingCalls.set(id, sessionID);
      return;
    }
    if (!pendingCalls.has(id)) return;
    pendingCalls.delete(id);
    const urls = pullURLs((event.data.content ?? []).map((content) => content.text ?? "").join("\n"));
    if (!urls.length) return;
    await loaded;
    const root = await rootOf(ctx, sessionID);
    if (await addPulls(root.id, urls)) {
      await save();
      notify(root.id);
    }
  }

  return {
    attach(ctx, registration) {
      const stopWatching = instances.size === 0 ? watchToolCalls(ctx) : undefined;
      const instance = { ctx, registration, stopWatching };
      instances.set(ctx, instance);
      schedulePolls();
      return () => {
        instance.stopWatching?.();
        instances.delete(ctx);
        const next = anyInstance();
        if (instance.stopWatching && next) next.stopWatching = watchToolCalls(next.ctx);
        if (!instances.size) {
          timer?.();
          timer = undefined;
          delete globalThis[trackerKey];
        }
      };
    },

    async overview(ctx, { sessionID, fresh }) {
      await loaded;
      // Desktop can still be routing a removed session while opening the overview.
      const current = sessionID ? await rootOf(ctx, sessionID).then(root => root.id, () => "") : "";
      const ids = Object.keys(state.sessions).filter(id => state.sessions[id].pulls.length);
      const roots = [];
      for (const id of ids) {
        const session = await ctx.session.get({ sessionID: id }).catch(() => null);
        if (session) roots.push(session);
      }
      if (fresh) {
        const urls = new Set(roots.flatMap(root => state.sessions[root.id].pulls));
        const queue = [...urls];
        async function worker() {
          while (queue.length) await refreshPull(queue.shift());
        }
        await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
        await save();
      }
      return {
        current,
        sessions: roots.map(root => ({
          id: root.id, title: root.title ?? "Untitled",
          archived: !!root.time?.archived,
          autoArchive: root.metadata?.[AUTO_ARCHIVE_KEY] !== false,
          pulls: state.sessions[root.id].pulls.map(url => state.pulls[url] ?? pullFromURL(url)),
        })),
      };
    },

    async view(ctx, sessionID) {
      await loaded;
      const root = await rootOf(ctx, sessionID);
      const entry = state.sessions[root.id];
      return {
        autoArchive: root.metadata?.[AUTO_ARCHIVE_KEY] !== false,
        pulls: (entry?.pulls ?? []).map((url) => state.pulls[url] ?? pullFromURL(url)),
      };
    },

    async setAutoArchive(ctx, sessionID, enabled) {
      const root = await rootOf(ctx, sessionID);
      // Session metadata updates replace the whole object.
      await ctx.session.update({ sessionID: root.id, metadata: { ...(root.metadata ?? {}), [AUTO_ARCHIVE_KEY]: enabled } });
      notify(root.id);
    },
  };
}

async function allAssistantMessages(sessionID) {
  const messages = [];
  let cursor;
  do {
    const query = new URLSearchParams({ type: "assistant", limit: "200", ...(cursor ? { cursor } : {}) });
    const { stdout } = await run("opencode", ["api", "get", `/api/session/${sessionID}/message?${query}`], {
      maxBuffer: 256 * 1024 * 1024,
      timeout: 60_000,
    });
    const page = JSON.parse(stdout);
    messages.push(...page.data);
    cursor = page.cursor?.next;
  } while (cursor);
  return messages;
}
