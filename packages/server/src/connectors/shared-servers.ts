import {
  AgentKind,
  checkSharedServers,
  InvalidState,
  sharedMcpServersOf,
  sharedServerOnFor,
  type Settings,
  type SharedCheck,
  type SharedMcpServer,
  type SharedMcpServerList,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
      .map(({ name, server }) => ({ name, server })),
  );

/**
 * The list of MCP servers Gram gives every agent (`AgentSettings.sharedMcpServers`), changed only
 * here, by `connectors.shared.set` from this computer's app, never by a settings patch or an agent.
 * The list is replaced whole and checked whole: nothing changes when one entry is refused. A change
 * restarts, once idle, the live sessions of each agent whose servers it changed.
 */
export const makeSharedServers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const hub = Option.getOrUndefined(yield* Effect.serviceOption(EventHub));

  const set = ({ servers }: SharedMcpServerList) =>
    Effect.gen(function* () {
      let before: ReadonlyArray<SharedMcpServer> = [];
      let checked: SharedCheck = { ok: false, errors: ["Nothing was saved."] };
      const settings = yield* store.updateSettings((current) => {
        before = sharedMcpServersOf(current.agents);
        checked = checkSharedServers(servers);
        return checked.ok ? withList(current, checked.servers) : current;
      }, SHARED_PATH);
      const result: SharedCheck = checked;
      if (!result.ok) return yield* new InvalidState({ message: result.errors.join(" ") });
      const after = sharedMcpServersOf(settings.agents);
      if (hub !== undefined) yield* hub.publish({ type: "settings.changed" });
      yield* Effect.forEach(
        AgentKind.literals.filter((agent) => givenTo(before, agent) !== givenTo(after, agent)),
        (agent) => runtimes.mcpConfigChanged({ agent, sessionOnly: true }),
        { discard: true },
      );
      return { servers: after } satisfies SharedMcpServerList;
    });

  return { set };
});
