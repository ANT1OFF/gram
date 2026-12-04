import {
  AgentKind,
  checkSharedServers,
  confirmedAfterSave,
  confirmedSharedServers,
  connectorSetOf,
  InvalidState,
  leftOutBy,
  sameSharedServer,
  sharedListRevision,
  sharedMcpServersOf,
  sharedServerOnFor,
  type ConfirmSharedMcpServer,
  type Settings,
  type SetSharedMcpServers,
  type SharedMcpServer,
  type SharedMcpServerEntry,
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

/** Why a save made from an older list was refused. */
export const CHANGED_ELSEWHERE =
  "The list changed since this window read it, so nothing was saved. Check it and try again.";

/** Why a save was refused when the confirmed servers couldn't be kept. */
export const NOT_KEPT =
  "Gram couldn't keep which servers you confirmed in its key store, so nothing was saved.";

const givenTo = (list: ReadonlyArray<SharedMcpServer>, agent: AgentKind) =>
  list
    .filter((entry) => sharedServerOnFor(entry, agent))
    .map(({ name, server }) => JSON.stringify({ name, server }));

/**
 * The list of MCP servers Gram gives every agent (`AgentSettings.sharedMcpServers`), changed only
 * here, from this computer's app, never by a settings patch or an agent:
 *
 * - `set` replaces the list, made from the revision it names and refused if the list moved on
 *   since, and checked whole. It confirms what the person did in it (`confirmedAfterSave`), and
 *   keeps that in the key vault before the list is written, so a failure saves nothing.
 * - `confirm` confirms one stored server as it stands, which an agent then gets.
 * - `state` is each stored server with whether it is confirmed, and where a workspace leaves it out.
 *
 * A change restarts, once idle, the live sessions of each agent whose servers it changed, whatever
 * the restart setting says when it takes one away.
 */
export const makeSharedServers = (seal: SharedSeal = sharedSeal()) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const hub = Option.getOrUndefined(yield* Effect.serviceOption(EventHub));
    const platform = process.platform === "win32" ? "windows" : "posix";

    const stored = Effect.map(store.getSettings, (settings) => sharedMcpServersOf(settings.agents));

    const state = () =>
      Effect.gen(function* () {
        const list = yield* stored;
        const confirmed = yield* seal.confirmed;
        const workspaces = yield* store.listWorkspaces;
        return {
          entries: list.map((server): SharedMcpServerEntry => {
            const agreed = confirmed.find((each) => each.name === server.name);
            const identity =
              server.server.type === "http"
                ? { name: server.name, url: server.server.url }
                : { name: server.name };
            const leftOutIn = workspaces
              .filter((each) => leftOutBy(connectorSetOf(each.charter), identity))
              .map((each) => each.workspace.name);
            return {
              server,
              status:
                agreed === undefined
                  ? "new"
                  : sameSharedServer(server, agreed)
                    ? "confirmed"
                    : "changed",
              ...(agreed !== undefined && !sameSharedServer(server, agreed)
                ? { confirmedAs: agreed }
                : {}),
              ...(leftOutIn.length === 0 ? {} : { leftOutIn }),
            };
          }),
          revision: sharedListRevision(list),
        } satisfies SharedMcpServerState;
      });

    const write = (
      revision: string,
      next: ReadonlyArray<SharedMcpServer>,
      confirmedNext: (before: ReadonlyArray<SharedMcpServer>) => ReadonlyArray<SharedMcpServer>,
    ) =>
      Effect.gen(function* () {
        const before = yield* stored;
        if (sharedListRevision(before) !== revision)
          return yield* new InvalidState({ message: CHANGED_ELSEWHERE });
        const given = confirmedSharedServers(before, yield* seal.confirmed);
        const keep = confirmedNext(before);
        yield* seal.keep(keep).pipe(Effect.mapError(() => new InvalidState({ message: NOT_KEPT })));
        let moved = false;
        yield* store.updateSettings((current) => {
          moved = sharedListRevision(sharedMcpServersOf(current.agents)) !== revision;
          return moved ? current : withList(current, next);
        }, SHARED_PATH);
        if (moved) return yield* new InvalidState({ message: CHANGED_ELSEWHERE });
        const after = confirmedSharedServers(next, keep);
        if (hub !== undefined) yield* hub.publish({ type: "settings.changed" });
        yield* Effect.forEach(
          AgentKind.literals,
          (agent) => {
            const was = givenTo(given, agent);
            const now = givenTo(after, agent);
            if (JSON.stringify(was) === JSON.stringify(now)) return Effect.void;
            const removed = was.some((each) => !now.includes(each));
            return runtimes.mcpConfigChanged({ agent, sessionOnly: true, always: removed });
          },
          { discard: true },
        );
        return yield* state();
      });

    const set = ({ servers, revision }: SetSharedMcpServers) =>
      Effect.gen(function* () {
        const checked = checkSharedServers(servers, platform);
        if (!checked.ok) return yield* new InvalidState({ message: checked.errors.join(" ") });
        const confirmed = yield* seal.confirmed;
        return yield* write(revision, checked.servers, (before) =>
          confirmedAfterSave(before, confirmed, checked.servers),
        );
      });

    const confirm = ({ name, revision }: ConfirmSharedMcpServer) =>
      Effect.gen(function* () {
        const list = yield* stored;
        const server = list.find((each) => each.name === name);
        if (server === undefined)
          return yield* new InvalidState({
            message: `There's no server named ${name} to confirm.`,
          });
        const confirmed = yield* seal.confirmed;
        return yield* write(revision, list, () => [
          ...confirmed.filter((each) => each.name !== name),
          server,
        ]);
      });

    return { set, confirm, state };
  });
