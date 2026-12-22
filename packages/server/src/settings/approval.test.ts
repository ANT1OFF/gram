import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SETTINGS, type AgentModel } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { canonicalRosterChanges } from "./approval.ts";

const CLAUDE: ReadonlyArray<AgentModel> = [
  {
    id: "opus",
    displayName: "Opus 5.6",
    resolvedId: "claude-opus-5-6",
    supportsEffort: true,
    efforts: ["low", "medium", "high"],
  },
  {
    id: "sonnet",
    displayName: "Sonnet 5.6",
    resolvedId: "claude-sonnet-5-6",
    supportsEffort: true,
    efforts: ["low", "medium", "high"],
  },
  {
    id: "claude-opus-5-5",
    displayName: "Opus 5.5",
    supportsEffort: true,
    efforts: ["low", "medium", "high"],
  },
];

const store = {
  listProfiles: Effect.succeed([]),
  getSettings: Effect.succeed(DEFAULT_SETTINGS),
};

const hosts = {
  get: (agent: string) =>
    Effect.succeed({
      listModels: () => Effect.succeed(agent === "claude" ? CLAUDE : []),
    }),
} as unknown as Parameters<typeof canonicalRosterChanges>[1];

describe("canonicalRosterChanges", () => {
  it.effect(
    "stores the alias for current Opus and Sonnet across roster, orchestrator and default slots while keeping older pins",
    () =>
      Effect.gen(function* () {
        const out = yield* canonicalRosterChanges(store, hosts, [
          {
            op: "set",
            key: "workspace.orchestratorModel",
            value: { agent: "claude", model: "Opus 5.6", variant: "high" },
          },
          {
            op: "set",
            key: "agents.defaultModel",
            value: { agent: "claude", model: "Sonnet 5.6" },
          },
          {
            op: "add",
            key: "workspace.workerModels",
            item: { agent: "claude", model: "OPUS" },
          },
          {
            op: "add",
            key: "agents.workerModels",
            item: { agent: "claude", model: "claude-opus-5-5" },
          },
          {
            op: "set",
            key: "workspace.orchestratorModel",
            value: { tier: "lead" },
          },
          {
            op: "add",
            key: "workspace.workerModels",
            item: { agent: "claude", model: "Opus 5.6", profileId: "gw-1" },
          },
        ]);

        expect(out).toEqual([
          {
            op: "set",
            key: "workspace.orchestratorModel",
            value: { agent: "claude", model: "opus", variant: "high" },
          },
          {
            op: "set",
            key: "agents.defaultModel",
            value: { agent: "claude", model: "sonnet" },
          },
          {
            op: "add",
            key: "workspace.workerModels",
            item: { agent: "claude", model: "opus" },
          },
          {
            op: "add",
            key: "agents.workerModels",
            item: { agent: "claude", model: "claude-opus-5-5" },
          },
          {
            op: "set",
            key: "workspace.orchestratorModel",
            value: { tier: "lead" },
          },
          {
            op: "add",
            key: "workspace.workerModels",
            item: { agent: "claude", model: "Opus 5.6", profileId: "gw-1" },
          },
        ]);
      }),
  );
});
