import {
  AgentKind,
  confirmedSharedServers,
  confirmShared,
  connectorSetOf,
  InvalidState,
  leftOutBy,
  NOT_AS_SEEN,
  sameSharedServer,
  sharedAddress,
  sharedListRevision,
  sharedMcpServersOf,
  sharedServerOnFor,
  sharedValueError,
  sharedValueKept,
  sharedValueNames,
  type ConfirmSharedMcpServer,
  type RemoveSharedMcpValue,
  type SetSharedMcpValue,
  type SignInSharedMcpServer,
  type FinishSharedSignIn,
  type SharedValues,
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
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { sharedSeal, sharedSignIns, sharedValueStore, type SharedSeal } from "./shared-seal.ts";
import type { SharedOutcome, SharedSignIns } from "./shared-sign-ins.ts";
import type { SharedValueStore } from "./shared-values.ts";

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

/** Why a value was refused when the key store couldn't keep or forget it. */
export const VALUE_NOT_KEPT =
  "Gram couldn't keep that value in its key store, so nothing changed. Try again, or restart Gram.";

/** What a save that landed says when the key store wouldn't forget the values it dropped. */
export const VALUES_NOT_FORGOTTEN =
  "Saved, but Gram couldn't forget the values it no longer gives from its key store. Save again, or restart Gram.";

/** Why a sign-out was refused when the key store couldn't forget the sign-in. */
export const SIGN_IN_NOT_FORGOTTEN =
  "Gram couldn't forget the sign-in in its key store, so it is still signed in. Try again, or restart Gram.";

/** Why a header value was refused: a header carries only plain ASCII, sent as typed. */
export const HEADER_VALUE_REFUSED =
  "A key that goes in a header can only use plain ASCII letters, digits and punctuation. Check it was copied whole.";

/** Why a value was refused for a server the person hasn't confirmed as it stands. */
export const CONFIRM_FIRST =
  "Confirm this server as it stands before giving it a value: no agent gets it until then.";

/** Why a save was refused when the confirmed servers couldn't be kept. */
export const NOT_KEPT =
  "Gram couldn't keep which servers you confirmed in its key store, so nothing was saved.";

const pruneValues = (
  values: SharedValueStore,
  was: ReadonlyArray<SharedMcpServer>,
  now: ReadonlyArray<SharedMcpServer>,
) => {
  const named = new Map<string, Set<string>>();
  for (const entry of now) {
    const address = sharedAddress(entry.server);
    const names = named.get(address) ?? new Set<string>();
    for (const name of sharedValueNames(entry.server)) names.add(name);
    named.set(address, names);
  }
  return Effect.forEach(
    new Set(was.map((entry) => sharedAddress(entry.server))),
    (address) => values.keepOnly(address, named.get(address) ?? new Set()),
    { discard: true },
  );
};

const signsIn = (server: SharedMcpServer["server"]) =>
  server.type === "http" && server.oauth === true;

const oauthUrls = (list: ReadonlyArray<SharedMcpServer>) =>
  new Set(
    list.flatMap((each) =>
      each.server.type === "http" && each.server.oauth === true ? [each.server.url] : [],
    ),
  );

const signOutReporting = (signIns: SharedSignIns, url: string, name: string) =>
  Effect.gen(function* () {
    const wasSignedIn = yield* signIns.signedIn(url);
    const at = yield* signIns.signsInAt(url);
    const revoked = yield* signIns.signOut(url);
    return wasSignedIn && !revoked ? [{ name, at: at ?? new URL(url).host }] : [];
  });

const signOutRemoved = (
  signIns: SharedSignIns,
  was: ReadonlyArray<SharedMcpServer>,
  now: ReadonlyArray<SharedMcpServer>,
) => {
  const kept = oauthUrls(now);
  return Effect.forEach(
    [...oauthUrls(was)].filter((url) => !kept.has(url)),
    (url) =>
      signOutReporting(
        signIns,
        url,
        was.find((each) => each.server.type === "http" && each.server.url === url)?.name ?? url,
      ),
  ).pipe(Effect.map((each) => each.flat()));
};

const withNotRevoked = (
  state: SharedMcpServerState,
  notRevoked: ReadonlyArray<{ readonly name: string; readonly at: string }>,
): SharedMcpServerState => (notRevoked.length === 0 ? state : { ...state, notRevoked });

const healthOf = (
  server: SharedMcpServer["server"],
  names: ReadonlyArray<string>,
  kept: SharedValues | undefined,
  credentials: { signedIn: boolean; outcome?: SharedOutcome | undefined } | undefined,
): SharedMcpServerEntry["health"] => {
  if (server.type === "http" && server.oauth === true && credentials?.signedIn !== true)
    return "needs-sign-in";
  if (names.some((name) => !sharedValueKept(server, kept, name))) return "needs-key";
  if (server.type !== "http" || credentials === undefined) return undefined;
  return credentials.outcome === "refused"
    ? server.oauth === true
      ? "needs-sign-in"
      : "refused"
    : credentials.outcome === "failing"
      ? "failing"
      : "working";
};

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
 * - `setValue` and `removeValue` keep or forget a value a confirmed server names (a stdio server's
 *   env, an http server's header), in the key vault, bound to its address (`sharedAddress`): never
 *   in the list, never sent back. `state` says only whether each is set. A save that removes the last server at an
 *   address forgets its values.
 *
 * A change restarts, once idle, the live sessions of each agent whose servers it changed, whatever
 * the restart setting says when it takes one away.
 */
export const makeSharedServers = (
  seal: SharedSeal = sharedSeal(),
  values: SharedValueStore = sharedValueStore(),
  signIns: SharedSignIns = sharedSignIns(),
) =>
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
        const credentials = new Map<
          string,
          { signedIn: boolean; at?: string | undefined; outcome?: SharedOutcome | undefined }
        >();
        for (const server of list)
          if (
            server.server.type === "http" &&
            (server.server.oauth === true || (server.server.headers ?? []).length > 0)
          )
            credentials.set(server.name, {
              signedIn:
                server.server.oauth === true && (yield* signIns.signedIn(server.server.url)),
              at:
                server.server.oauth === true
                  ? yield* signIns.signsInAt(server.server.url)
                  : undefined,
              outcome: signIns.outcomeOf(server.server.url),
            });
        const keptFor = new Map<string, SharedValues | undefined>();
        const unreadable = new Set<string>();
        for (const server of list)
          if (sharedValueNames(server.server).length > 0) {
            const address = sharedAddress(server.server);
            const read = yield* Effect.result(values.read(address));
            if (Result.isSuccess(read)) keptFor.set(address, read.success);
            else unreadable.add(address);
          }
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
            const names = sharedValueNames(server.server);
            const unread = names.length > 0 && unreadable.has(sharedAddress(server.server));
            const kept = names.length === 0 ? undefined : keptFor.get(sharedAddress(server.server));
            const health = healthOf(server.server, names, kept, credentials.get(server.name));
            const signsInAt = credentials.get(server.name)?.at;
            return {
              server,
              status,
              ...(status === "changed" && agreed !== undefined ? { confirmedAs: agreed } : {}),
              ...(leftOutIn.length === 0 ? {} : { leftOutIn }),
              ...(unread ? { valuesUnread: true as const } : {}),
              ...(names.length === 0 && !signsIn(server.server)
                ? {}
                : {
                    valuesNotFor:
                      server.server.type === "stdio"
                        ? (["opencode", "folder-not-trusted", "older-claude"] as const)
                        : (["opencode", "older-claude"] as const),
                  }),
              ...(health === undefined ? {} : { health }),
              ...(signsInAt === undefined ? {} : { signsInAt }),
              ...(names.length === 0
                ? {}
                : {
                    values: names.map((name) => ({
                      name,
                      set: sharedValueKept(server.server, kept, name),
                    })),
                  }),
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
        yield* pruneValues(values, [...before, ...confirmed], decided.list).pipe(
          Effect.retry({ times: 1 }),
          Effect.mapError(() => new InvalidState({ message: VALUES_NOT_FORGOTTEN })),
        );
        const notRevoked = yield* signOutRemoved(
          signIns,
          [...before, ...confirmed],
          decided.list,
        ).pipe(Effect.mapError(() => new InvalidState({ message: VALUES_NOT_FORGOTTEN })));
        return withNotRevoked(yield* state(), notRevoked);
      });

    const set = ({ servers, revision }: SetSharedMcpServers) => write(revision, { save: servers });

    const confirm = ({ server }: ConfirmSharedMcpServer) => write(undefined, { confirm: server });

    const changeValue = (
      shown: SharedMcpServer,
      name: string,
      value: Redacted.Redacted<string> | undefined,
    ) =>
      writing.withPermits(1)(
        Effect.gen(function* () {
          const list = yield* stored;
          const confirmed = yield* confirmedNow;
          const given = confirmedSharedServers(list, confirmed, platform);
          const entry = given.find((each) => sameSharedServer(each, shown));
          if (entry === undefined) {
            const asStored = list.some((each) => sameSharedServer(each, shown));
            return yield* new InvalidState({ message: asStored ? CONFIRM_FIRST : NOT_AS_SEEN });
          }
          const named = entry.server.type === "http" ? name.toLowerCase() : name;
          if (!sharedValueNames(entry.server).includes(named))
            return yield* new InvalidState({ message: `${entry.name} doesn't take ${name}.` });
          if (value !== undefined) {
            const refused = sharedValueError(Redacted.value(value));
            if (refused !== undefined) return yield* new InvalidState({ message: refused });
            if (entry.server.type === "http" && !/^[\x20-\x7e]*$/.test(Redacted.value(value)))
              return yield* new InvalidState({ message: HEADER_VALUE_REFUSED });
          }
          yield* values
            .set(sharedAddress(entry.server), named, value)
            .pipe(Effect.mapError(() => new InvalidState({ message: VALUE_NOT_KEPT })));
          if (hub !== undefined) yield* hub.publish({ type: "settings.changed" });
          yield* Effect.forEach(
            AgentKind.literals.filter((agent) => sharedServerOnFor(entry, agent)),
            (agent) =>
              runtimes.mcpConfigChanged({ agent, sessionOnly: true, always: value === undefined }),
            { discard: true },
          );
          return yield* state();
        }),
      );

    const setValue = ({ server, name, value }: SetSharedMcpValue) =>
      changeValue(server, name, value);

    const removeValue = ({ server, name }: RemoveSharedMcpValue) =>
      changeValue(server, name, undefined);

    const oauthEntry = (shown: SharedMcpServer) =>
      Effect.gen(function* () {
        const list = yield* stored;
        const confirmed = yield* confirmedNow;
        const entry = confirmedSharedServers(list, confirmed, platform).find((each) =>
          sameSharedServer(each, shown),
        );
        if (entry === undefined) {
          const asStored = list.some((each) => sameSharedServer(each, shown));
          return yield* new InvalidState({ message: asStored ? CONFIRM_FIRST : NOT_AS_SEEN });
        }
        if (entry.server.type !== "http" || entry.server.oauth !== true)
          return yield* new InvalidState({ message: `${entry.name} doesn't sign in with OAuth.` });
        return { entry, url: entry.server.url };
      });

    const restartFor = (url: string, always: boolean) =>
      Effect.gen(function* () {
        const list = yield* stored;
        if (hub !== undefined) yield* hub.publish({ type: "settings.changed" });
        yield* Effect.forEach(
          AgentKind.literals.filter((agent) =>
            list.some(
              (each) =>
                each.server.type === "http" &&
                each.server.url === url &&
                sharedServerOnFor(each, agent),
            ),
          ),
          (agent) => runtimes.mcpConfigChanged({ agent, sessionOnly: true, always }),
          { discard: true },
        );
      });

    const signIn = ({ server, client }: SignInSharedMcpServer) =>
      Effect.gen(function* () {
        const { url } = yield* oauthEntry(server);
        const given =
          client === undefined
            ? undefined
            : {
                id: client.id.trim(),
                secret: client.secret && Redacted.value(client.secret).trim(),
                issuer: client.issuer,
              };
        if (
          given !== undefined &&
          ([given.id, given.secret ?? "x"].some(
            (each) => each === "" || sharedValueError(each) !== undefined,
          ) ||
            !URL.canParse(given.issuer))
        )
          return yield* new InvalidState({
            message: "Enter the client ID (and secret) as the server shows them.",
          });
        return yield* signIns
          .start(url, given)
          .pipe(Effect.mapError((error) => new InvalidState({ message: error.message })));
      });

    const stillWanted = (url: string) =>
      Effect.gen(function* () {
        const list = yield* stored;
        const confirmed = yield* confirmedNow;
        return confirmedSharedServers(list, confirmed, platform).some(
          (each) =>
            each.server.type === "http" && each.server.oauth === true && each.server.url === url,
        );
      }).pipe(Effect.orElseSucceed(() => false));

    const finishSignIn = ({ attemptId }: FinishSharedSignIn) =>
      Effect.gen(function* () {
        const url = yield* signIns
          .finish(attemptId, stillWanted)
          .pipe(Effect.mapError((error) => new InvalidState({ message: error.message })));
        yield* restartFor(url, false);
        return yield* state();
      });

    const signOut = ({ server }: SignInSharedMcpServer) =>
      Effect.gen(function* () {
        const { entry, url } = yield* oauthEntry(server);
        const notRevoked = yield* signOutReporting(signIns, url, entry.name).pipe(
          Effect.mapError(() => new InvalidState({ message: SIGN_IN_NOT_FORGOTTEN })),
        );
        yield* restartFor(url, true);
        return withNotRevoked(yield* state(), notRevoked);
      });

    return { set, confirm, state, setValue, removeValue, signIn, finishSignIn, signOut };
  });

/** The `connectors.shared.*` RPC handlers over `shared`. */
export const sharedServerHandlers = (
  shared: Effect.Success<ReturnType<typeof makeSharedServers>>,
) => ({
  "connectors.shared.state": shared.state,
  "connectors.shared.set": shared.set,
  "connectors.shared.confirm": shared.confirm,
  "connectors.shared.setValue": shared.setValue,
  "connectors.shared.removeValue": shared.removeValue,
  "connectors.shared.signIn": shared.signIn,
  "connectors.shared.finishSignIn": shared.finishSignIn,
  "connectors.shared.signOut": shared.signOut,
});
