import {
  AgentKind,
  confirmedSharedServers,
  confirmShared,
  connectorSetOf,
  InvalidState,
  leftOutBy,
  sharedListRevision,
  sharedMcpServersOf,
  sharedServerOnFor,
  type ConfirmSharedMcpServer,
  type Settings,
  type SetSharedMcpServers,
  type SharedConfirmation,
  type SharedMcpServer,
  type SharedMcpServerEntry,
  type SharedMcpServerState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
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

/** Why a save or a confirmation was refused when the confirmed servers couldn't be read. */
export const NOT_READ =
  "Gram couldn't read which servers you confirmed from its key store, so nothing was saved.";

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
 *   since; `confirm` confirms one server exactly as the person was shown it. What either
 *   confirms is decided by `confirmShared` alone, and kept in the key vault before the list is
 *   written, so a failure saves nothing.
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
    const writing = yield* Semaphore.make(1);

    const stored = Effect.map(store.getSettings, (settings) => sharedMcpServersOf(settings.agents));
    const confirmedNow = seal.confirmed.pipe(
      Effect.mapError(() => new InvalidState({ message: NOT_READ })),
    );

    const state = () =>
      Effect.gen(function* () {
        const list = yield* stored;
        const confirmed = yield* seal.confirmed.pipe(Effect.orElseSucceed(() => []));
        const given = confirmedSharedServers(list, confirmed, platform);
        const workspaces = yield* store.listWorkspaces;
        return {
          entries: list.map((server): SharedMcpServerEntry => {
            const agreed = confirmed.find(
              (each) => each.name.toLowerCase() === server.name.toLowerCase(),
            );
            const identity =
              server.server.type === "http"
                ? { name: server.name, url: server.server.url }
                : { name: server.name };
            const leftOutIn = workspaces
              .filter((each) => leftOutBy(connectorSetOf(each.charter), identity))
              .map((each) => each.workspace.name);
            const status = given.includes(server)
              ? "confirmed"
              : agreed === undefined
                ? "new"
                : "changed";
            return {
              server,
              status,
              ...(status === "changed" && agreed !== undefined ? { confirmedAs: agreed } : {}),
              ...(leftOutIn.length === 0 ? {} : { leftOutIn }),
            };
          }),
          revision: sharedListRevision(list),
        } satisfies SharedMcpServerState;
      });

    const write = (revision: string | undefined, request: SharedConfirmation) =>
      writing.withPermits(1)(writeNow(revision, request));

    const writeNow = (revision: string | undefined, request: SharedConfirmation) =>
      Effect.gen(function* () {
        const before = yield* stored;
        if (revision !== undefined && sharedListRevision(before) !== revision)
          return yield* new InvalidState({ message: CHANGED_ELSEWHERE });
        const confirmed = yield* confirmedNow;
        const decided = confirmShared(before, confirmed, request, platform);
        if (!decided.ok) return yield* new InvalidState({ message: decided.errors.join(" ") });
        yield* seal
          .keep(decided.confirmed)
          .pipe(Effect.mapError(() => new InvalidState({ message: NOT_KEPT })));
        let moved = false;
        const beforeRevision = sharedListRevision(before);
        yield* store.updateSettings((current) => {
          moved = sharedListRevision(sharedMcpServersOf(current.agents)) !== beforeRevision;
          return moved ? current : withList(current, decided.list);
        }, SHARED_PATH);
        if (moved) {
          yield* seal.keep(confirmed).pipe(Effect.ignore);
          return yield* new InvalidState({ message: CHANGED_ELSEWHERE });
        }
        const given = confirmedSharedServers(before, confirmed, platform);
        const after = confirmedSharedServers(decided.list, decided.confirmed, platform);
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

    const set = ({ servers, revision }: SetSharedMcpServers) => write(revision, { save: servers });

    const confirm = ({ server }: ConfirmSharedMcpServer) => write(undefined, { confirm: server });

    return { set, confirm, state };
  });
