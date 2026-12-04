import {
  confirmedSharedServers,
  confirmShared,
  InvalidState,
  sameSharedServer,
  sharedAddress,
  sharedListRevision,
  sharedValueError,
  sharedValueNames,
  type SharedConfirmed,
  type SharedMcpServer,
  type SharedMcpServerEntry,
  type SharedMcpServerState,
  type SharedSignInStarted,
} from "@gram/contracts";

import type { ConnectorsApi } from "./types";

/** What a spec can make the mock's shared servers do, as the person's own setup would. */
export interface SharedServersMockControls {
  /**
   * Writes `server` into the shared list past Gram, as a program editing the settings store would:
   * in place of a stored server of its name, or `beside` it as a second of that name.
   */
  plantSharedServer(server: SharedMcpServer, options?: { readonly beside?: boolean }): void;
  /** What the server at `url` answered the proxy last: its row's state. */
  answerSharedServer(url: string, outcome: "working" | "refused" | "failing"): void;
  /** Gram can no longer read its key store. */
  lockSharedKeyStore(locked?: boolean): void;
  /** Saves of the list wait until called again with `false`. */
  holdSharedSaves(held: boolean): void;
  /** Every sign-in service answers revocation with an error from now on. */
  refuseSharedRevoke(): void;
}

const MOCK_ISSUER = "https://auth.example.invalid";

const NO_REGISTRATION = "byo";

const LOOK_ALIKE = "idn";

const LOOK_ALIKE_ISSUER = "https://\u0430uth.example.invalid";

const LONG_PATH = "realm";

const LONG_PATH_ISSUER =
  "https://auth.example.invalid/realms/averyveryverylongtenantnamewithoutanybreaksatall/protocol/openidconnect";

const issuerFor = (url: string) => {
  const host = new URL(url).hostname;
  return host.includes(LOOK_ALIKE)
    ? LOOK_ALIKE_ISSUER
    : host.includes(LONG_PATH)
      ? LONG_PATH_ISSUER
      : MOCK_ISSUER;
};

const labelOf = (issuer: string) => {
  const url = new URL(issuer);
  return `${url.host}${url.pathname.replace(/\/$/, "")}`;
};

const signsIn = (server: SharedMcpServer["server"]) =>
  server.type === "http" && server.oauth === true;

/** The shared list's RPCs over an in-memory list, key store and sign-ins, as the server keeps them. */
export function createSharedServersMock(
  delay: (ms: number) => Promise<void>,
): Pick<
  ConnectorsApi,
  | "getSharedConnectors"
  | "setSharedConnectors"
  | "confirmSharedConnector"
  | "setSharedValue"
  | "removeSharedValue"
  | "signInSharedConnector"
  | "finishSharedSignIn"
  | "signOutSharedConnector"
> &
  SharedServersMockControls {
  let shared: ReadonlyArray<SharedMcpServer> = [];
  let confirmed: ReadonlyArray<SharedMcpServer> = [];
  let unreadable = false;
  let refuseRevoke = false;
  let saves = Promise.withResolvers<void>();
  saves.resolve();
  const unrevoked = (removed: ReadonlyArray<{ readonly name: string; readonly url: string }>) =>
    refuseRevoke
      ? removed
          .filter(
            (each, i) =>
              signedIn.has(each.url) && removed.findIndex((other) => other.url === each.url) === i,
          )
          .map((each) => ({ name: each.name, at: signedIn.get(each.url)! }))
      : [];
  const kept = new Map<string, Set<string>>();
  const signedIn = new Map<string, string>();
  const outcomes = new Map<string, "working" | "refused" | "failing">();
  const attempts = new Map<string, string>();

  const healthOf = (server: SharedMcpServer["server"]): SharedMcpServerEntry["health"] => {
    const names = sharedValueNames(server);
    if (signsIn(server) && server.type === "http" && !signedIn.has(server.url))
      return "needs-sign-in";
    if (names.some((name) => !(kept.get(sharedAddress(server))?.has(name) ?? false)))
      return "needs-key";
    if (server.type !== "http" || (names.length === 0 && !signsIn(server))) return undefined;
    const outcome = outcomes.get(server.url);
    return outcome === "refused"
      ? signsIn(server)
        ? "needs-sign-in"
        : "refused"
      : (outcome ?? "working");
  };

  const entryOf = (server: SharedMcpServer, given: ReadonlyArray<SharedMcpServer>) => {
    const agreed = confirmed.find((each) => each.name === server.name);
    const status = given.includes(server) ? "confirmed" : agreed === undefined ? "new" : "changed";
    const names = sharedValueNames(server.server);
    const credentialed = names.length > 0 || signsIn(server.server);
    const health = unreadable && names.length > 0 ? undefined : healthOf(server.server);
    const at =
      server.server.type === "http" && signsIn(server.server)
        ? signedIn.get(server.server.url)
        : undefined;
    return {
      server,
      status,
      ...(status === "changed" && agreed !== undefined ? { confirmedAs: agreed } : {}),
      ...(unreadable && names.length > 0 ? { valuesUnread: true as const } : {}),
      ...(credentialed
        ? {
            valuesNotFor:
              server.server.type === "stdio"
                ? (["opencode", "folder-not-trusted", "older-claude"] as const)
                : (["opencode", "older-claude"] as const),
          }
        : {}),
      ...(health === undefined ? {} : { health }),
      ...(at === undefined ? {} : { signsInAt: at }),
      ...(names.length === 0
        ? {}
        : {
            values: names.map((name) => ({
              name,
              set: !unreadable && (kept.get(sharedAddress(server.server))?.has(name) ?? false),
            })),
          }),
    } satisfies SharedMcpServerEntry;
  };

  const state = (): SharedMcpServerState => {
    const given = confirmedSharedServers(shared, confirmed);
    return {
      entries: shared.map((server) => entryOf(server, given)),
      revision: sharedListRevision(shared),
    };
  };

  const keep = (decided: SharedConfirmed) => {
    if (!decided.ok) throw new InvalidState({ message: decided.errors.join(" ") });
    const named = new Map<string, Set<string>>();
    for (const each of decided.list)
      named.set(sharedAddress(each.server), new Set(sharedValueNames(each.server)));
    for (const [address, names] of kept)
      for (const name of names) if (!(named.get(address)?.has(name) ?? false)) names.delete(name);
    const urls = new Set(
      decided.list.flatMap((each) =>
        each.server.type === "http" && signsIn(each.server) ? [each.server.url] : [],
      ),
    );
    const removed = [...shared, ...confirmed].flatMap((each) =>
      each.server.type === "http" && signsIn(each.server) && !urls.has(each.server.url)
        ? [{ name: each.name, url: each.server.url }]
        : [],
    );
    const notRevoked = unrevoked(removed);
    for (const url of signedIn.keys()) if (!urls.has(url)) signedIn.delete(url);
    shared = decided.list;
    confirmed = decided.confirmed;
    return notRevoked.length === 0 ? state() : { ...state(), notRevoked };
  };

  const confirmedAsShown = (shown: SharedMcpServer) => {
    const entry = confirmedSharedServers(shared, confirmed).find((each) =>
      sameSharedServer(each, shown),
    );
    if (entry === undefined)
      throw new InvalidState({
        message: "Confirm this server as it stands first: no agent gets it until then.",
      });
    return entry;
  };

  return {
    getSharedConnectors: async () => {
      await delay(10);
      return state();
    },
    setSharedConnectors: async (servers, revision) => {
      await delay(10);
      await saves.promise;
      if (revision !== sharedListRevision(shared))
        throw new InvalidState({
          message: "The list changed since this window read it, so nothing was saved.",
        });
      return keep(confirmShared(shared, confirmed, { save: servers }));
    },
    confirmSharedConnector: async (server) => {
      await delay(10);
      return keep(confirmShared(shared, confirmed, { confirm: server }));
    },
    setSharedValue: async (server, name, value) => {
      await delay(10);
      if (unreadable)
        throw new InvalidState({
          message:
            "Gram couldn't keep that value in its key store, so nothing changed. Try again, or restart Gram.",
        });
      const entry = confirmedAsShown(server);
      const refused = sharedValueError(value);
      if (refused !== undefined) throw new InvalidState({ message: refused });
      if (entry.server.type === "http" && !/^[\x20-\x7e]*$/.test(value))
        throw new InvalidState({
          message:
            "A key that goes in a header can only use plain ASCII letters, digits and punctuation. Check it was copied whole.",
        });
      const address = sharedAddress(entry.server);
      const named = entry.server.type === "http" ? name.toLowerCase() : name;
      kept.set(address, new Set([...(kept.get(address) ?? []), named]));
      if (entry.server.type === "http") outcomes.delete(entry.server.url);
      return state();
    },
    removeSharedValue: async (server, name) => {
      await delay(10);
      const entry = confirmedAsShown(server);
      kept
        .get(sharedAddress(entry.server))
        ?.delete(entry.server.type === "http" ? name.toLowerCase() : name);
      return state();
    },
    signInSharedConnector: async (server, client) => {
      await delay(10);
      const entry = confirmedAsShown(server);
      if (entry.server.type !== "http" || !signsIn(entry.server))
        throw new InvalidState({ message: `${entry.name} doesn't sign in with OAuth.` });
      const url = entry.server.url;
      const issuer = issuerFor(url);
      const at = labelOf(issuer);
      if (
        new URL(url).hostname.startsWith(NO_REGISTRATION) &&
        (client === undefined || client.issuer !== issuer)
      )
        return {
          needsClient: true,
          at,
          issuer,
          redirectUri: "http://127.0.0.1/callback",
        } satisfies SharedSignInStarted;
      const attemptId = `attempt-${attempts.size + 1}`;
      attempts.set(attemptId, url);
      return { attemptId, url: `${MOCK_ISSUER}/authorize?state=${attemptId}`, at };
    },
    finishSharedSignIn: async (attemptId) => {
      await delay(10);
      const url = attempts.get(attemptId);
      attempts.delete(attemptId);
      if (url === undefined)
        throw new InvalidState({ message: "This sign-in has ended. Start again." });
      signedIn.set(url, labelOf(issuerFor(url)));
      outcomes.delete(url);
      return state();
    },
    signOutSharedConnector: async (server) => {
      await delay(10);
      const entry = confirmedAsShown(server);
      if (entry.server.type !== "http") return state();
      const notRevoked = unrevoked([{ name: entry.name, url: entry.server.url }]);
      signedIn.delete(entry.server.url);
      return notRevoked.length === 0 ? state() : { ...state(), notRevoked };
    },
    plantSharedServer: (server, options) => {
      shared = [
        ...(options?.beside === true ? shared : shared.filter((each) => each.name !== server.name)),
        server,
      ];
    },
    answerSharedServer: (url, outcome) => {
      outcomes.set(url, outcome);
    },
    lockSharedKeyStore: (locked = true) => {
      unreadable = locked;
    },
    holdSharedSaves: (held) => {
      if (held) saves = Promise.withResolvers<void>();
      else saves.resolve();
    },
    refuseSharedRevoke: () => {
      refuseRevoke = true;
    },
  };
}
