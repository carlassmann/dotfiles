import { Plugin } from "@opencode/plugin";
import { SubscriptionUsage } from "./rpc.js";
import { collectUsage } from "./usage.js";
import { dashboard } from "./format.js";

// Desktop windows and TUIs poll independently; one shared result keeps upstream calls rare.
const CACHE_MS = 60_000;

export default Plugin.define({
  id: "dotfiles.subscription-usage",
  async setup(ctx) {
    // Keep GPT-Live on the direct API key without exposing paid chat models alongside the pool.
    await ctx.model.transform((editor) => {
      if (!editor.list("chatgpt-proxy").length) return;
      for (const model of editor.list("openai")) {
        if (model.type === "chat" && !model.id.startsWith("gpt-live")) editor.remove("openai", model.id);
      }
    });

    let cached;

    async function activeCredential(integrationID) {
      const connection = await ctx.integration.connection.active(integrationID);
      return connection ? ctx.integration.connection.resolve(connection) : undefined;
    }

    async function report() {
      const [openai, opencode] = await Promise.all([activeCredential("openai"), activeCredential("opencode")]);
      return collectUsage({ openai, opencode });
    }

    function load(input) {
      if (input?.fresh || !cached || Date.now() - cached.at >= CACHE_MS) {
        const result = report();
        cached = { at: Date.now(), result };
        result.catch(() => { if (cached?.result === result) cached = undefined; });
      }
      return cached.result;
    }

    await ctx.rpc.register(SubscriptionUsage, {
      report: load,
      dashboard: async input => dashboard(await load(input)),
    });
  },
});
