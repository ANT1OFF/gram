import { AgentUnavailable, COMMANDS_NEEDED, runsWithoutCommands } from "@gram/contracts";
import type { AgentKind } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { OpenSessionOptions } from "./host.ts";

/** Why `agent` can't hold a session that runs no commands; absent when it can, or wasn't asked. */
export const commandsRefusal = (
  agent: AgentKind,
  o: Pick<OpenSessionOptions, "commands">,
): string | undefined =>
  o.commands === "none" && !runsWithoutCommands(agent) ? COMMANDS_NEEDED : undefined;

/** Refuses to open `o` on an agent that can't be held to running no commands. */
export const refuseCommands = (
  agent: AgentKind,
  o: Pick<OpenSessionOptions, "commands">,
): Effect.Effect<void, AgentUnavailable> => {
  const message = commandsRefusal(agent, o);
  return message === undefined
    ? Effect.void
    : Effect.fail(new AgentUnavailable({ agent, reason: "startup-failed", message }));
};

const GIT_RUNS_NOTHING: ReadonlyArray<readonly [string, string]> = [
  ["safe.bareRepository", "explicit"],
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
];

/**
 * Git settings, as environment variables added to those `env` already gives, for a process whose
 * git may read a folder a thread wrote in: a repository's own settings then name no program that
 * looking at it runs.
 */
export const gitRunsNothing = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> => {
  const given = Number(env["GIT_CONFIG_COUNT"] ?? "0");
  const from = Number.isSafeInteger(given) && given > 0 ? given : 0;
  return {
    GIT_CONFIG_COUNT: String(from + GIT_RUNS_NOTHING.length),
    ...Object.fromEntries(
      GIT_RUNS_NOTHING.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${from + index}`, key],
        [`GIT_CONFIG_VALUE_${from + index}`, value],
      ]),
    ),
  };
};
