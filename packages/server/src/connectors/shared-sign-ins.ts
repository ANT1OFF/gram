import { randomBytes, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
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

/** What the proxy last learned of a server, for its row: by URL, in memory. */
export type SharedOutcome = "working" | "refused" | "failing";

const REFRESH_AHEAD_MS = 60_000;

/**
 * What the person registers as the redirect address of an OAuth app they make for Gram: loopback
 * on any port, which an authorization server lets a native app pick at each sign-in (RFC 8252).
 */
export const GIVEN_CLIENT_REDIRECT = "http://127.0.0.1/callback";

/** A client the person registered for Gram at a server that doesn't let Gram register itself. */
export interface GivenClient {
  readonly id: string;
  readonly secret?: string | undefined;
}

/** A sign-in's page, or that the server needs a client the person registers for Gram first. */
export type SignInStart =
  | { readonly attemptId: string; readonly url: string }
  | { readonly needsClient: true; readonly at: string; readonly redirectUri: string };

const portOf = (redirectUri: string | undefined) =>
  redirectUri === undefined ? 0 : Number(new URL(redirectUri).port) || 0;

const failure = (error: unknown) =>
  error instanceof SharedOAuthError ? error.message : "The sign-in couldn't be finished.";

/**
 * Gram's OAuth sign-ins to shared servers, one per URL whatever its name: started and finished
 * from this computer's app, kept in `store`, refreshed one at a time per URL, and signed out of
 * with the provider's revocation where it has one. A token only ever goes to the URL it was
 * signed in for (`resource`, and the record's `for`).
 */
export const makeSharedSignIns = (store: SharedOAuthStore, fetcher: OAuthFetch = fetch) => {
  const attempts = new Map<
    string,
    {
      readonly url: string;
      readonly record: SharedOAuthRecord;
      readonly verifier: string;
      readonly listener: CallbackListener;
    }
  >();
  const refreshing = new Map<string, Promise<string | undefined>>();
  const outcomes = new Map<string, SharedOutcome>();

  const start = (url: string, given?: GivenClient) =>
    Effect.tryPromise({
      try: async (): Promise<SignInStart> => {
        for (const [id, other] of attempts)
          if (other.url === url) {
            other.listener.close();
            attempts.delete(id);
          }
        const info = await discoverOAuth(url, fetcher);
        const before = await Effect.runPromise(
          store.read(url).pipe(Effect.orElseSucceed(() => undefined)),
        );
        const state = randomBytes(18).toString("base64url");
        const reuse = before?.issuer === info.issuer ? before.client : undefined;
        if (given === undefined && reuse?.given !== true && info.registrationEndpoint === undefined)
          return {
            needsClient: true,
            at: new URL(info.issuer).host,
            redirectUri: GIVEN_CLIENT_REDIRECT,
          };
        const listener = await listenForCallback(
          state,
          info.issuer,
          given !== undefined || reuse?.given === true ? 0 : portOf(reuse?.redirectUri),
        );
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
          ...(before?.tokens === undefined || before.issuer !== info.issuer
            ? {}
            : { tokens: before.tokens }),
        };
        const verifier = newVerifier();
        const attemptId = randomUUID();
        attempts.set(attemptId, { url, record, verifier, listener });
        return { attemptId, url: authorizationUrl(record, verifier, state) };
      },
      catch: (error) => new SharedOAuthError(failure(error)),
    });

  const finish = (attemptId: string) =>
    Effect.gen(function* () {
      const attempt = attempts.get(attemptId);
      if (attempt === undefined)
        return yield* Effect.fail(new SharedOAuthError("This sign-in has ended. Start again."));
      const tokens = yield* Effect.tryPromise({
        try: async () =>
          exchangeCode(attempt.record, await attempt.listener.code, attempt.verifier, fetcher),
        catch: (error) => new SharedOAuthError(failure(error)),
      }).pipe(Effect.ensuring(Effect.sync(() => attempts.delete(attemptId))));
      yield* store
        .write(attempt.url, { ...attempt.record, tokens })
        .pipe(
          Effect.mapError(
            () => new SharedOAuthError("Gram couldn't keep the sign-in in its key store."),
          ),
        );
      outcomes.delete(attempt.url);
      return attempt.url;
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
      const refresh = (async () => {
        try {
          const next = await refreshTokens(record, fetcher);
          const { tokens: _old, ...rest } = record;
          await Effect.runPromise(
            store.write(url, next === undefined ? rest : { ...rest, tokens: next }),
          );
          if (next === undefined) outcomes.set(url, "refused");
          return next?.access;
        } catch {
          outcomes.set(url, "failing");
          return stale || tokens.expiresAt === undefined || tokens.expiresAt <= Date.now()
            ? undefined
            : tokens.access;
        } finally {
          refreshing.delete(url);
        }
      })();
      refreshing.set(url, refresh);
      return yield* Effect.promise(() => refresh);
    });

  const signOut = (url: string) =>
    Effect.gen(function* () {
      const record = yield* store.read(url);
      const revoked =
        record === undefined
          ? false
          : yield* Effect.promise(() => revokeTokens(record, fetcher).catch(() => false));
      yield* store.forget(url);
      outcomes.delete(url);
      return revoked;
    });

  const signedIn = (url: string): Effect.Effect<boolean> =>
    store.read(url).pipe(
      Effect.map((record) => record?.tokens !== undefined),
      Effect.orElseSucceed(() => false),
    );

  const signsInAt = (url: string): Effect.Effect<string | undefined> =>
    store.read(url).pipe(
      Effect.map((record) => (record === undefined ? undefined : new URL(record.issuer).host)),
      Effect.orElseSucceed(() => undefined),
    );

  return {
    /** Whether Gram holds a token for `url`, without asking the server anything. */
    signedIn,
    /** The host `url`'s sign-in happens at, once Gram has started one there. */
    signsInAt,
    start,
    finish,
    /**
     * A token for `url` the server should still take: the kept one, or a refreshed one when it is
     * about to expire or `stale` (the server just refused it). `undefined` when Gram isn't signed
     * in, or the server no longer takes the refresh token, which then counts as signed out.
     */
    accessToken,
    /** Signs out of `url`: revokes the grant where the server can, and forgets it. Whether it was revoked. */
    signOut,
    /** What the proxy last learned of `url`. */
    outcomeOf: (url: string) => outcomes.get(url),
    /** The proxy tells what `url` answered. */
    learned: (url: string, outcome: SharedOutcome) => {
      outcomes.set(url, outcome);
    },
  };
};

export type SharedSignIns = ReturnType<typeof makeSharedSignIns>;
