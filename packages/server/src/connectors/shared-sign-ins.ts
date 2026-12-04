import { randomBytes, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import {
  authorizationUrl,
  discoverOAuth,
  exchangeCode,
  listenForCallback,
  newVerifier,
  refreshTokens,
  registerClient,
  revokeTokens,
  SharedOAuthError,
  type CallbackListener,
  type OAuthFetch,
  type SharedOAuthRecord,
  type SharedOAuthStore,
} from "./shared-oauth.ts";
import {
  guardedOAuthFetch,
  pinnedOAuthFetch,
  systemLookup,
  type OAuthLookup,
} from "./shared-oauth-fetch.ts";

/** What the proxy last learned of a server, for its row: by URL, in memory. */
export type SharedOutcome = "working" | "refused" | "failing";

const REFRESH_AHEAD_MS = 60_000;

/**
 * What the person registers as the redirect address of an OAuth app they make for Gram: loopback
 * on any port, which an authorization server lets a native app pick at each sign-in (RFC 8252).
 */
export const GIVEN_CLIENT_REDIRECT = "http://127.0.0.1/callback";

/**
 * A client the person registered for Gram at a server that doesn't let Gram register itself, and
 * the issuer they registered it at: it is sent to that issuer and no other.
 */
export interface GivenClient {
  readonly id: string;
  readonly secret?: string | undefined;
  readonly issuer: string;
}

/**
 * A sign-in's page and the host it signs in at, or that the server needs a client the person
 * registers for Gram at `issuer` first; `changedFrom` is the issuer they registered one at before,
 * when the server now signs in somewhere else.
 */
export type SignInStart =
  | { readonly attemptId: string; readonly url: string; readonly at: string }
  | {
      readonly needsClient: true;
      readonly at: string;
      readonly issuer: string;
      readonly redirectUri: string;
      readonly changedFrom?: string;
    };

/** How Gram reaches a server's sign-in: injected in tests, whose servers are synthetic. */
export interface SignInNetwork {
  /** The connection out, for the server at `serverUrl`. */
  readonly transport?: ((serverUrl: string) => OAuthFetch) | undefined;
  readonly lookup?: OAuthLookup | undefined;
  readonly timeoutMs?: number | undefined;
}

const portOf = (redirectUri: string | undefined) =>
  redirectUri === undefined ? 0 : Number(new URL(redirectUri).port) || 0;

const failure = (error: unknown) =>
  error instanceof SharedOAuthError ? error.message : "The sign-in couldn't be finished.";

const issuerKey = (issuer: string) => {
  try {
    const url = new URL(issuer);
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  } catch {
    return issuer;
  }
};

/**
 * How an issuer is named to the person: its host as the URL parser writes it (`xn--` for another
 * script), with its path when it has one, so two issuers on one host read apart.
 */
export const issuerLabel = (issuer: string): string => {
  try {
    const url = new URL(issuer);
    const path = url.pathname.replace(/\/$/, "");
    return `${url.host}${path}`;
  } catch {
    return issuer;
  }
};

const sameIssuer = (a: string, b: string) => issuerKey(a) === issuerKey(b);

const SIGNED_OUT_MEANWHILE =
  "The sign-in ended: Gram was signed out of this server, or it changed, while you were signing in. Start again.";

/**
 * Gram's OAuth sign-ins to shared servers, one per URL whatever its name: started and finished
 * from this computer's app, kept in `store`, refreshed one at a time per URL, and signed out of
 * with the provider's revocation where it has one. A token only ever goes to the URL it was
 * signed in for (`resource`, and the record's `for`), and a client the person gave only to the
 * issuer they gave it for. A sign-out wins: a refresh or sign-in that lands after it keeps nothing.
 */
export const makeSharedSignIns = (store: SharedOAuthStore, network: SignInNetwork = {}) => {
  const lookup = network.lookup ?? systemLookup;
  const transport =
    network.transport ?? ((serverUrl: string) => pinnedOAuthFetch(serverUrl, lookup));
  const fetchFor = (url: string) =>
    guardedOAuthFetch(url, { transport: transport(url), lookup, timeoutMs: network.timeoutMs });
  const attempts = new Map<
    string,
    {
      readonly url: string;
      readonly record: SharedOAuthRecord;
      readonly verifier: string;
      readonly listener: CallbackListener;
      readonly generation: number;
    }
  >();
  const refreshing = new Map<string, Promise<string | undefined>>();
  const outcomes = new Map<string, SharedOutcome>();
  const generations = new Map<string, number>();
  const writes = makeKeyedLock<string>();
  const generationOf = (url: string) => generations.get(url) ?? 0;
  const read = (url: string) =>
    Effect.runPromise(store.read(url).pipe(Effect.orElseSucceed(() => undefined)));

  const keepIfCurrent = (
    url: string,
    generation: number,
    record: SharedOAuthRecord,
    anew = false,
  ) =>
    Effect.runPromise(
      writes.withLock(
        url,
        Effect.suspend(() =>
          generationOf(url) === generation
            ? store.write(url, record).pipe(
                Effect.tap(() => Effect.sync(() => anew && generations.set(url, generation + 1))),
                Effect.as(true),
              )
            : Effect.succeed(false),
        ),
      ),
    );

  const endAttempts = (url: string) => {
    for (const [id, other] of attempts)
      if (other.url === url) {
        other.listener.close();
        attempts.delete(id);
      }
  };

  const forget = (url: string) =>
    Effect.gen(function* () {
      generations.set(url, generationOf(url) + 1);
      endAttempts(url);
      const record = yield* store.read(url);
      const revoked =
        record === undefined
          ? false
          : yield* Effect.promise(() => revokeTokens(record, fetchFor(url)).catch(() => false));
      yield* writes.withLock(
        url,
        Effect.suspend(() => {
          generations.set(url, generationOf(url) + 1);
          return store.forget(url);
        }),
      );
      outcomes.delete(url);
      return revoked;
    });

  const dropped = (url: string, record: SharedOAuthRecord, tokens: SharedOAuthRecord["tokens"]) =>
    tokens === undefined
      ? Promise.resolve(false)
      : revokeTokens({ ...record, tokens }, fetchFor(url)).catch(() => false);

  const start = (url: string, given?: GivenClient) =>
    Effect.tryPromise({
      try: async (): Promise<SignInStart> => {
        endAttempts(url);
        let generation = generationOf(url);
        const fetcher = fetchFor(url);
        const info = await discoverOAuth(url, fetcher);
        const at = issuerLabel(info.issuer);
        const before = await read(url);
        const moved = before !== undefined && !sameIssuer(before.issuer, info.issuer);
        if (moved) {
          if (generationOf(url) !== generation) throw new SharedOAuthError(SIGNED_OUT_MEANWHILE);
          await Effect.runPromise(forget(url));
          generation = generationOf(url);
        }
        const reuse = moved ? undefined : before?.client;
        const askForClient = (changedFrom: string | undefined): SignInStart => ({
          needsClient: true,
          at,
          issuer: info.issuer,
          redirectUri: GIVEN_CLIENT_REDIRECT,
          ...(changedFrom === undefined ? {} : { changedFrom }),
        });
        if (given !== undefined && !sameIssuer(given.issuer, info.issuer)) {
          const registeredAt = issuerLabel(given.issuer);
          if (info.registrationEndpoint === undefined) return askForClient(registeredAt);
          throw new SharedOAuthError(
            `This server now signs in at ${at}, not at ${registeredAt} where you registered Gram. Sign in again to sign in at ${at}.`,
          );
        }
        if (given === undefined && reuse?.given !== true && info.registrationEndpoint === undefined)
          return askForClient(
            moved && before.client.given === true ? issuerLabel(before.issuer) : undefined,
          );
        const state = randomBytes(18).toString("base64url");
        const listener = await listenForCallback({
          state,
          issuer: info.issuer,
          issRequired: info.issRequired,
          port: given !== undefined || reuse?.given === true ? 0 : portOf(reuse?.redirectUri),
        });
        const client =
          given !== undefined
            ? {
                id: given.id,
                ...(given.secret === undefined ? {} : { secret: given.secret }),
                redirectUri: listener.redirectUri,
                given: true as const,
              }
            : reuse?.given === true
              ? { ...reuse, redirectUri: listener.redirectUri }
              : reuse !== undefined && reuse.redirectUri === listener.redirectUri
                ? reuse
                : await registerClient(info, listener.redirectUri, fetcher).catch(
                    (error: unknown) => {
                      listener.close();
                      throw error;
                    },
                  );
        const record: SharedOAuthRecord = {
          for: url,
          issuer: info.issuer,
          authorizationEndpoint: info.authorizationEndpoint,
          tokenEndpoint: info.tokenEndpoint,
          ...(info.revocationEndpoint === undefined
            ? {}
            : { revocationEndpoint: info.revocationEndpoint }),
          ...(info.scope === undefined ? {} : { scope: info.scope }),
          client,
        };
        if (generationOf(url) !== generation) {
          listener.close();
          throw new SharedOAuthError(SIGNED_OUT_MEANWHILE);
        }
        const verifier = newVerifier();
        const attemptId = randomUUID();
        attempts.set(attemptId, { url, record, verifier, listener, generation });
        return { attemptId, url: authorizationUrl(record, verifier, state), at };
      },
      catch: (error) => new SharedOAuthError(failure(error)),
    });

  const finish = (attemptId: string, stillWanted: (url: string) => Effect.Effect<boolean>) =>
    Effect.gen(function* () {
      const attempt = attempts.get(attemptId);
      if (attempt === undefined)
        return yield* Effect.fail(new SharedOAuthError("This sign-in has ended. Start again."));
      const { url, record, generation } = attempt;
      const tokens = yield* Effect.tryPromise({
        try: async () =>
          exchangeCode(record, await attempt.listener.code, attempt.verifier, fetchFor(url)),
        catch: (error) => new SharedOAuthError(failure(error)),
      }).pipe(Effect.ensuring(Effect.sync(() => attempts.delete(attemptId))));
      const wanted = yield* stillWanted(url);
      const kept =
        wanted &&
        (yield* Effect.tryPromise({
          try: () => keepIfCurrent(url, generation, { ...record, tokens }, true),
          catch: () => new SharedOAuthError("Gram couldn't keep the sign-in in its key store."),
        }));
      if (!kept) {
        yield* Effect.promise(() => dropped(url, record, tokens));
        return yield* Effect.fail(new SharedOAuthError(SIGNED_OUT_MEANWHILE));
      }
      outcomes.delete(url);
      return url;
    });

  const accessToken = (url: string, stale = false): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const record = yield* store.read(url).pipe(Effect.orElseSucceed(() => undefined));
      const tokens = record?.tokens;
      if (record === undefined || tokens === undefined) return undefined;
      const fresh =
        tokens.expiresAt === undefined || tokens.expiresAt - Date.now() > REFRESH_AHEAD_MS;
      if (fresh && !stale) return tokens.access;
      const running = refreshing.get(url);
      if (running !== undefined) return yield* Effect.promise(() => running);
      const generation = generationOf(url);
      const refresh = (async () => {
        try {
          const next = await refreshTokens(record, fetchFor(url));
          const { tokens: _old, ...rest } = record;
          if (
            !(await keepIfCurrent(
              url,
              generation,
              next === undefined ? rest : { ...rest, tokens: next },
            ))
          ) {
            await dropped(url, record, next);
            return (await read(url))?.tokens?.access;
          }
          if (next === undefined) outcomes.set(url, "refused");
          return next?.access;
        } catch {
          if (generationOf(url) !== generation) return (await read(url))?.tokens?.access;
          outcomes.set(url, "failing");
          return stale || tokens.expiresAt === undefined || tokens.expiresAt <= Date.now()
            ? undefined
            : tokens.access;
        }
      })().finally(() => {
        if (refreshing.get(url) === refresh) refreshing.delete(url);
      });
      refreshing.set(url, refresh);
      return yield* Effect.promise(() => refresh);
    });

  const signedIn = (url: string): Effect.Effect<boolean> =>
    store.read(url).pipe(
      Effect.map((record) => record?.tokens !== undefined),
      Effect.orElseSucceed(() => false),
    );

  const signsInAt = (url: string): Effect.Effect<string | undefined> =>
    store.read(url).pipe(
      Effect.map((record) => (record === undefined ? undefined : issuerLabel(record.issuer))),
      Effect.orElseSucceed(() => undefined),
    );

  return {
    /** Whether Gram holds a token for `url`, without asking the server anything. */
    signedIn,
    /** The host `url`'s sign-in happens at, once Gram has started one there. */
    signsInAt,
    start,
    /**
     * Waits for the person to come back from the sign-in page and keeps its tokens, if `url` is
     * still `stillWanted` and Gram wasn't signed out of it meanwhile.
     */
    finish,
    /**
     * A token for `url` the server should still take: the kept one, or a refreshed one when it is
     * about to expire or `stale` (the server just refused it). `undefined` when Gram isn't signed
     * in, or the server no longer takes the refresh token, which then counts as signed out.
     */
    accessToken,
    /**
     * Signs out of `url`: ends any sign-in or refresh under way, revokes the grant where the
     * server can, and forgets it. Whether it was revoked.
     */
    signOut: forget,
    /** What the proxy last learned of `url`. */
    outcomeOf: (url: string) => outcomes.get(url),
    /** The proxy tells what `url` answered. */
    learned: (url: string, outcome: SharedOutcome) => {
      outcomes.set(url, outcome);
    },
  };
};

export type SharedSignIns = ReturnType<typeof makeSharedSignIns>;
