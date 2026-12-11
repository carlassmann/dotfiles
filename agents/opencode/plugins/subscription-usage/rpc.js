import { Rpc } from "@opencode/plugin/rpc";

export const SubscriptionUsage = Rpc.define({
  id: "dotfiles.subscription-usage",
  methods: {
    report: {
      input: {
        type: "object",
        properties: { fresh: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { generatedAt: { type: "number" }, sections: { type: "array" } },
        required: ["generatedAt", "sections"],
      },
    },
  },
  events: {},
});
