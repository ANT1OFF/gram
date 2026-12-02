import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import { HttpServerResponse } from "../platform/unstable.ts";

import { makeLaunchToken, tokensEqual } from "./auth.ts";

export { COMPANION_SOCKET_PATH } from "./auth.ts";

/** How long a companion boot token stays good unused. */
export const COMPANION_BOOT_TTL_MS = 60_000;

export interface CompanionSignInShape {
  /**
   * A new companion sign-in: its single-use boot token. Any sign-in before it ends, with its
   * sockets.
   */
  readonly mint: () => string;
  /** Ends the companion's sign-in, closing its sockets. */
  readonly revoke: () => void;
  /** Whether `token` is the companion's unused, unexpired boot token. */
  readonly bootMatches: (token: string) => boolean;
  /** Uses up the boot token: the companion's origin key, or undefined when it doesn't match. */
  readonly redeem: (token: string) => string | undefined;
  /** Whether `key` is the live companion sign-in's origin key. */
  readonly keyMatches: (key: string) => boolean;
  /**
   * Calls `listener` once, when the sign-in whose key is `key` ends (at once when it has already);
   * returns its removal.
   */
  readonly onEnd: (key: string, listener: () => void) => () => void;
}

/**
 * The companion's sign-in, narrower than the launch's: the desktop app asks for it over its parent
 * port when it starts the companion and ends it when the companion goes. It lives in memory only,
 * so a restarted server has none until the app asks again.
 */
export const makeCompanionSignIn = (
  now: () => number = () => performance.now(),
): CompanionSignInShape => {
  let boot: { readonly token: string; readonly at: number } | undefined;
  let key: string | undefined;
  let listeners = new Set<() => void>();
  const end = () => {
    boot = undefined;
    key = undefined;
    const ended = listeners;
    listeners = new Set();
    for (const listener of ended) listener();
  };
  const bootMatches = (token: string) =>
    boot !== undefined && now() - boot.at < COMPANION_BOOT_TTL_MS && tokensEqual(token, boot.token);
  return {
    mint: () => {
      end();
      boot = { token: makeLaunchToken(), at: now() };
      key = makeLaunchToken();
      return boot.token;
    },
    revoke: end,
    bootMatches,
    redeem: (token) => {
      if (!bootMatches(token)) return undefined;
      boot = undefined;
      return key;
    },
    keyMatches: (given) => key !== undefined && tokensEqual(given, key),
    onEnd: (given, listener) => {
      if (key === undefined || !tokensEqual(given, key)) {
        listener();
        return () => undefined;
      }
      const live = listeners;
      live.add(listener);
      return () => void live.delete(listener);
    },
  };
};

/** Runs the companion's socket until it ends or the companion's sign-in does. */
export const untilSignedOut = <E, R>(
  signIn: CompanionSignInShape,
  key: string,
  socket: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.raceFirst(
    socket,
    Effect.callback<HttpServerResponse.HttpServerResponse>((resume) =>
      Effect.sync(
        signIn.onEnd(key, () =>
          resume(Effect.succeed(HttpServerResponse.text("signed out", { status: 401 }))),
        ),
      ),
    ),
  );

interface CompanionMessagePort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { readonly data: unknown }) => void): unknown;
}

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Answers the desktop app's `{ type: "companion.signIn", id }` with
 * `{ type: "companion.signedIn", id, token }`, and ends the sign-in on `{ type: "companion.signOut" }`.
 * Only the app that started this server holds the parent port.
 */
export const serveCompanionMessages = (port: CompanionMessagePort, signIn: CompanionSignInShape) =>
  port.on("message", ({ data }) => {
    if (!Predicate.isObject(data)) return;
    if (data["type"] === "companion.signOut") {
      signIn.revoke();
      return;
    }
    const id = data["id"];
    if (data["type"] !== "companion.signIn" || typeof id !== "string" || !REQUEST_ID.test(id))
      return;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Electron MessagePortMain
    port.postMessage({ type: "companion.signedIn", id, token: signIn.mint() });
  });

export class CompanionSignIn extends Context.Service<CompanionSignIn, CompanionSignInShape>()(
  "@gram/server/CompanionSignIn",
) {
  /** One sign-in at a time, asked for over the parent port when there is one. */
  static readonly layer = Layer.effect(
    CompanionSignIn,
    Effect.sync(() => {
      const signIn = makeCompanionSignIn();
      const port = (process as { parentPort?: CompanionMessagePort }).parentPort;
      if (port !== undefined) serveCompanionMessages(port, signIn);
      return signIn;
    }),
  );
}
