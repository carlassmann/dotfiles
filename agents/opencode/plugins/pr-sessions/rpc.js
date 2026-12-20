import { Rpc } from "@opencode/plugin/rpc";

const sessionInput = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false,
};

export const PullSessions = Rpc.define({
  id: "dotfiles.pr-sessions",
  methods: {
    overview: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, fresh: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { sessions: { type: "array" }, current: { type: "string" } },
        required: ["sessions", "current"],
      },
    },
    pulls: {
      input: sessionInput,
      output: {
        type: "object",
        properties: { autoArchive: { type: "boolean" }, pulls: { type: "array" } },
        required: ["autoArchive", "pulls"],
      },
    },
    setAutoArchive: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, enabled: { type: "boolean" } },
        required: ["sessionID", "enabled"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: false },
    },
  },
  events: {
    updated: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
    },
  },
});
