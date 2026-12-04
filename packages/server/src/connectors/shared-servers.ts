import {
  AgentKind,
  checkSharedServers,
  InvalidState,
  sharedMcpServersOf,
  sharedServerOnFor,
  type Settings,
  type SharedCheck,
  sharedListRevision,
  type SetSharedMcpServers,
  type SharedMcpServer,
  type SharedMcpServerState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { EventHub } from "../events/event-hub.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { sharedSeal, type SharedSeal } from "./shared-seal.ts";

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

/** Why a save made from an older list was refused. */
export const CHANGED_ELSEWHERE =
  "The list changed since this window read it, so nothing was saved. Check it and try again.";

const stateOf = (seal: SharedSeal, servers: ReadonlyArray<SharedMcpServer>) =>
  Effect.map(seal.confirmed(servers), (confirmed): SharedMcpServerState => ({
    servers,
    revision: sharedListRevision(servers),
    confirmed,
  }));

/**
 * The list of MCP servers Gram gives every agent (`AgentSettings.sharedMcpServers`), changed only
 * here, by `connectors.shared.set` from this computer's app, never by a settings patch or an agent.
 * A save names the revision it was made from and is refused if the list has moved on since; the
 * list is checked whole, so nothing changes when one entry is refused. Each save is the person's
 * confirmation of the list (`SharedSeal`). A change restarts, once idle, the live sessions of each
 * agent whose servers it changed.
 */
export const makeSharedServers = (seal: SharedSeal = sharedSeal()) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const hub = Option.getOrUndefined(yield* Effect.serviceOption(EventHub));
    const platform = process.platform === "win32" ? "windows" : "posix";

    const state = () =>
      Effect.flatMap(store.getSettings, (settings) =>
        stateOf(seal, sharedMcpServersOf(settings.agents)),
      );

    const set = ({ servers, revision }: SetSharedMcpServers) =>
      Effect.gen(function* () {
        let before: ReadonlyArray<SharedMcpServer> = [];
        let checked: SharedCheck = { ok: false, errors: ["Nothing was saved."] };
        const settings = yield* store.updateSettings((current) => {
          before = sharedMcpServersOf(current.agents);
          checked =
            sharedListRevision(before) !== revision
              ? { ok: false, errors: [CHANGED_ELSEWHERE] }
              : checkSharedServers(servers, platform);
          return checked.ok ? withList(current, checked.servers) : current;
        }, SHARED_PATH);
        const result: SharedCheck = checked;
        if (!result.ok) return yield* new InvalidState({ message: result.errors.join(" ") });
        const given = (yield* seal.confirmed(before)) ? before : [];
        const after = sharedMcpServersOf(settings.agents);
        yield* seal.confirm(after);
        if (hub !== undefined) yield* hub.publish({ type: "settings.changed" });
        yield* Effect.forEach(
          AgentKind.literals.filter((agent) => givenTo(given, agent) !== givenTo(after, agent)),
          (agent) => runtimes.mcpConfigChanged({ agent, sessionOnly: true }),
          { discard: true },
        );
        return yield* stateOf(seal, after);
      });

    return { set, state };
  });
