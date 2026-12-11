import { For } from "solid-js";
import { createStore } from "solid-js/store";
import { ComposerPill, createKeyed, Plugin, Style, type ComposerPillView, type MountedSession } from "@opencode/plugin/gui";
import { Browser } from "@opencode/plugin/gui/browser";
import { PullSessions } from "../rpc.js";
import css from "./gui.css?inline";

type PullState = "open" | "merged" | "closed";
type Pull = { url: string; repo: string; number: number; title?: string; state?: PullState };
type SessionPulls = { autoArchive: boolean; pulls: Pull[] };

const REFRESH_MS = 60_000;
const STATE_ICONS = { open: "branch", merged: "circle-check", closed: "circle-x" } as const;

export default Plugin.define({
  setup(ctx) {
    const [bySession, setBySession] = createStore<Record<string, SessionPulls>>({});
    const browser = ctx.use(Browser);
    const rpc = () => ctx.client.rpc(PullSessions);

    async function load(sessionID: string) {
      try {
        setBySession(sessionID, (await rpc().pulls({ sessionID })) as SessionPulls);
      } catch {
        // The server part may still be starting; the next refresh retries.
      }
    }

    createKeyed(
      () => ctx.sessions.current()?.id,
      (sessionID) => {
        void load(sessionID);
        const timer = setInterval(() => void load(sessionID), REFRESH_MS);
        const stop = rpc().events.on("updated", (event) => {
          if (event.data.sessionID === sessionID) void load(sessionID);
        });
        return () => {
          clearInterval(timer);
          stop();
        };
      },
    );

    function openPull(session: MountedSession, url: string) {
      const pane = browser();
      if (pane.status === "active" && pane.value.canOpen(session, url)) pane.value.open(session, url);
      else ctx.system.openExternal(url);
    }

    async function setAutoArchive(sessionID: string, enabled: boolean) {
      setBySession(sessionID, "autoArchive", enabled);
      await rpc().setAutoArchive({ sessionID, enabled });
    }

    const counts = (pulls: Pull[]) => ({
      open: pulls.filter((pull) => pull.state === "open").length,
      merged: pulls.filter((pull) => pull.state === "merged").length,
    });

    function pillLabel(pulls: Pull[]) {
      if (pulls.length === 1) return `PR #${pulls[0].number} · ${pulls[0].state ?? "…"}`;
      const { open, merged } = counts(pulls);
      return [`${pulls.length} PRs`, open && `${open} open`, merged && `${merged} merged`].filter(Boolean).join(" · ");
    }

    ctx.add(Style, css);

    ctx.add(ComposerPill, {
      id: "pulls",
      show: (input): ComposerPillView | undefined => {
        const pulls = bySession[input.session.id]?.pulls ?? [];
        if (!pulls.length) return undefined;
        const { open, merged } = counts(pulls);
        return {
          label: pillLabel(pulls),
          icon: open ? "branch" : "circle-check",
          tone: !open && merged ? "success" : undefined,
          title: "Pull requests of this session",
        };
      },
      menu: (input) => {
        const current = () => bySession[input.session.id];
        return (
          <div class="pr-sessions">
            <For each={current()?.pulls ?? []}>
              {(pull) => (
                <button
                  type="button"
                  class="pr-sessions__pull"
                  data-state={pull.state}
                  onClick={() => {
                    input.close();
                    openPull(input.session, pull.url);
                  }}
                >
                  <ctx.ui.Icon name={STATE_ICONS[pull.state ?? "open"]} size="small" />
                  <span class="pr-sessions__number">#{pull.number}</span>
                  <span class="pr-sessions__title">{pull.title ?? pull.repo}</span>
                  <span class="pr-sessions__state">{pull.state ?? "…"}</span>
                </button>
              )}
            </For>
            <div class="pr-sessions__setting">
              <ctx.ui.Switch
                label="Archive when merged"
                description="Archives this session once every PR is merged or closed"
                checked={current()?.autoArchive ?? true}
                onChange={(enabled) => void setAutoArchive(input.session.id, enabled)}
              />
            </div>
          </div>
        );
      },
    });
  },
});
