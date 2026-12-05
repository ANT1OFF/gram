import {
  AgentUnavailable,
  LATER_DEFAULT_AGENTS,
  localSubscriptionDefault,
  type AgentKind,
  type AgentModel,
  type ModelRef,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type { AgentHosts } from "./agent-hosts.ts";
import { AGENT_NAMES } from "./agent-names.ts";

type Listed = Result.Result<ReadonlyArray<AgentModel>, AgentUnavailable>;

const listEach = <const A extends ReadonlyArray<AgentKind>>(
  hosts: AgentHosts["Service"],
  agents: A,
): Effect.Effect<ReadonlyArray<Listed>> =>
  Effect.forEach(
    agents,
    (agent) =>
      hosts.get(agent).pipe(
        Effect.flatMap((host) => host.listModels()),
        Effect.result,
      ),
    { concurrency: agents.length },
  );

const success = (result: Listed | undefined) =>
  result !== undefined && Result.isSuccess(result) ? result.success : undefined;

/**
 * Called only when no explicit model was supplied or saved. Discovery never selects a gateway.
 * Antigravity and Grok Build are asked only when neither Claude Code nor Codex lists a model, so
 * a machine with either of those starts no other agent to find out.
 */
export const discoverDefaultModel = (
  hosts: AgentHosts["Service"],
): Effect.Effect<ModelRef, AgentUnavailable> =>
  Effect.gen(function* () {
    const first = yield* listEach(hosts, ["claude", "codex"] as const);
    const model = localSubscriptionDefault(success(first[0]), success(first[1]));
    if (model !== undefined) return model;
    const later = yield* listEach(hosts, LATER_DEFAULT_AGENTS);
    const laterModel = localSubscriptionDefault(
      undefined,
      undefined,
      Object.fromEntries(LATER_DEFAULT_AGENTS.map((agent, i) => [agent, success(later[i])])),
    );
    if (laterModel !== undefined) return laterModel;
    if (hosts.elsewhere === true && Result.isFailure(first[0]!)) return yield* first[0].failure;
    const agents = ["claude", "codex", ...LATER_DEFAULT_AGENTS] as const;
    return yield* new AgentUnavailable({
      agent: "claude",
      message: `No local agent offered a default model. ${[...first, ...later]
        .map(
          (result, i) =>
            `${AGENT_NAMES[agents[i]!]}: ${Result.isFailure(result) ? result.failure.message : "no models listed"}`,
        )
        .join(". ")}. Select an agent and check its installation and login.`,
    });
  });
