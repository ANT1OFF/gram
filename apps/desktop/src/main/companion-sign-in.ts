import { randomUUID } from "node:crypto";

import * as Predicate from "effect/Predicate";

const SIGN_IN_TIMEOUT_MS = 10_000;
const SIGN_IN_ATTEMPTS = 3;

/**
 * The companion's own sign-in, asked of the server over its parent port. The server answers with a
 * single-use boot token for a sign-in that reaches only the companion's socket; main puts it in
 * the app's boot URL in place of the launch token, so the companion never holds the launch's.
 */
export function createCompanionSignIn(options: {
  readonly post: (message: unknown) => void;
  /** The app's boot URL, or undefined while the server isn't up. */
  readonly appUrl: () => string | undefined;
  readonly setTimeout: (run: () => void, ms: number) => { unref?: () => unknown } | number;
}) {
  const pending = new Map<string, (token: string | undefined) => void>();
  const ask = () => {
    const id = randomUUID();
    return new Promise<string | undefined>((resolve) => {
      pending.set(id, resolve);
      options.setTimeout(() => {
        if (pending.delete(id)) resolve(undefined);
      }, SIGN_IN_TIMEOUT_MS);
      options.post({ type: "companion.signIn", id });
    });
  };
  return {
    /**
     * A boot URL that signs the companion in, or undefined when the server didn't give one. Asks
     * again when an answer is late: each ask ends the sign-in before it, so only the last counts.
     */
    signIn: async (): Promise<string | undefined> => {
      const appUrl = options.appUrl();
      if (appUrl === undefined) return undefined;
      for (let attempt = 0; attempt < SIGN_IN_ATTEMPTS; attempt += 1) {
        const token = await ask();
        if (token === undefined) continue;
        const url = new URL(appUrl);
        url.searchParams.set("boot", token);
        return url.href;
      }
      return undefined;
    },
    /** Ends the companion's sign-in on the server, closing its socket. */
    signOut: () => options.post({ type: "companion.signOut" }),
    /** Takes the server's answer to a sign-in; false for any other message. */
    accept: (message: unknown): boolean => {
      if (!Predicate.isObject(message) || message["type"] !== "companion.signedIn") return false;
      const { id, token } = message;
      if (typeof id !== "string" || typeof token !== "string") return true;
      const resolve = pending.get(id);
      pending.delete(id);
      resolve?.(token);
      return true;
    },
  };
}

export type CompanionSignIn = ReturnType<typeof createCompanionSignIn>;
