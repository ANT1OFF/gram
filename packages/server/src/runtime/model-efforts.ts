import type { AgentSession } from "@gram/agents";
import {
  AgentUnavailable,
  InvalidState,
  type ThreadId,
  type ModelRef,
  ReasoningVariant,
  customModelsOf,
  gatewayAgentModel,
  withCustomModels,
  type AgentKind,
  type SpeedMode,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { AgentHosts } from "./agent-hosts.ts";

/** A model a thread can run on, with the reasoning efforts it takes; none when it has no setting. */
export interface ModelEfforts {
  readonly id: string;
  /** The name the picker shows it by, which `resolveModel` also takes. */
  readonly displayName: string;
  readonly resolvedId?: string;
  readonly speeds: ReadonlyArray<SpeedMode>;
  readonly efforts: ReadonlyArray<ReasoningVariant>;
}

/**
 * The models `models.list` gives the picker for `agent` (through `profileId` when set), so what the
 * server accepts or keeps for a thread is what the user could have picked.
 */
export const selectableModels = (
  store: Pick<ThreadStore["Service"], "listProfiles" | "getSettings">,
  hosts: AgentHosts["Service"],
  agent: AgentKind,
  profileId: string | undefined,
): Effect.Effect<ReadonlyArray<ModelEfforts>, AgentUnavailable> =>
  Effect.gen(function* () {
    const listed = yield* listedModels(store, hosts, agent, profileId);
    const settings = yield* store.getSettings;
    return withCustomModels(listed, customModelsOf(settings, agent)).map((m) => ({
      id: m.id,
      displayName: m.displayName,
      ...(m.resolvedId === undefined ? {} : { resolvedId: m.resolvedId }),
      speeds: m.speeds ?? [],
      efforts: m.supportsEffort ? (m.efforts ?? ReasoningVariant.literals) : [],
    }));
  });

const listedModels = (
  store: Pick<ThreadStore["Service"], "listProfiles">,
  hosts: AgentHosts["Service"],
  agent: AgentKind,
  profileId: string | undefined,
) =>
  Effect.gen(function* () {
    if (profileId === undefined) return yield* (yield* hosts.get(agent)).listModels();
    const profile = (yield* store.listProfiles).find((p) => p.id === profileId);
    if (profile === undefined) {
      return yield* new AgentUnavailable({
        agent,
        message: `unknown gateway profile ${profileId}`,
      });
    }
    return profile.models.map((model) => gatewayAgentModel(model, agent));
  });

export const confirmSelection = (
  session: AgentSession | undefined,
  threadId: ThreadId,
  model: ModelRef,
) =>
  Effect.gen(function* () {
    if (!session?.confirmedModel) return;
    yield* session.setModel(model);
    if (model.model !== "default" && session.confirmedModel() !== model.model)
      return yield* new InvalidState({
        threadId,
        message: "Antigravity did not confirm the requested model.",
      });
  });
