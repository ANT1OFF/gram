import { APP_TOOLS_SERVER_NAME } from "@gram/agents";
import {
  AgentKind,
  InvalidState,
  saveSharedServer,
  sharedMcpServersOf,
  sharedServerOnFor,
  type RemoveSharedMcpServerPayload,
  type SaveSharedMcpServerPayload,
  type Settings,
  type SharedMcpServer,
  type SharedMcpServerList,
  type SharedSaveResult,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { randomUUID } from "node:crypto";
import { EventHub } from "../events/event-hub.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const SHARED_PATH = [["agents", "sharedMcpServers"]] as const;

const withList = (settings: Settings, servers: ReadonlyArray<SharedMcpServer>): Settings => {
  const { sharedMcpServers: _previous, ...agents } = settings.agents;
  return {
    ...settings,
    agents: servers.length === 0 ? agents : { ...agents, sharedMcpServers: [...servers] },
  };
};

const givenTo = (list: ReadonlyArray<SharedMcpServer>, agent: AgentKind) =>
  JSON.stringify(
    list
      .filter((entry) => sharedServerOnFor(entry, agent))
      .map(({ name, server }) => ({
        name,
        server,
      })),
  );

/**
 * The list of MCP servers Gram gives every agent (`AgentSettings.sharedMcpServers`), changed only
 * here: by Settings → Connectors from this computer's app, never by a settings patch or an agent.
 * A change restarts, once idle, the live sessions of each agent whose servers it changed.
 */
export const makeSharedServers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const hub = Option.getOrUndefined(yield* Effect.serviceOption(EventHub));

  const change = (apply: (list: ReadonlyArray<SharedMcpServer>) => SharedSaveResult) =>
    Effect.gen(function* () {
      let before: ReadonlyArray<SharedMcpServer> = [];
      let outcome: SharedSaveResult = { ok: false, errors: ["Nothing was saved."] };
      const settings = yield* store.updateSettings((current) => {
        before = sharedMcpServersOf(current.agents);
        outcome = apply(before);
        return outcome.ok ? withList(current, outcome.servers) : current;
      }, SHARED_PATH);
      const result: SharedSaveResult = outcome;
      if (!result.ok) return yield* new InvalidState({ message: result.errors.join(" ") });
      const after = sharedMcpServersOf(settings.agents);
      if (hub !== undefined) yield* hub.publish({ type: "settings.changed" });
      yield* Effect.forEach(
        AgentKind.literals.filter((agent) => givenTo(before, agent) !== givenTo(after, agent)),
        (agent) => runtimes.mcpConfigChanged({ agent }),
        { discard: true },
      );
      return { servers: after } satisfies SharedMcpServerList;
    });

  const save = (payload: SaveSharedMcpServerPayload) =>
    Effect.gen(function* () {
      const now = Date.now();
      const id = randomUUID();
      return yield* change((list) =>
        saveSharedServer(list, payload, { id, now, reserved: [APP_TOOLS_SERVER_NAME] }),
      );
    });

  const remove = ({ id }: RemoveSharedMcpServerPayload) =>
    change((list) =>
      list.some((entry) => entry.id === id)
        ? { ok: true, servers: list.filter((entry) => entry.id !== id) }
        : { ok: false, errors: ["That server is no longer in the list."] },
    );

  return { save, remove };
});
