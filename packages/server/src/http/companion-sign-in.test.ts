import { describe, expect, it } from "@effect/vitest";

import {
  authorize,
  COMPANION_SOCKET_PATH,
  ORIGIN_KEY_HEADER,
  ORIGIN_KEY_PROTOCOL,
  tokenCookieName,
  type AuthRequest,
} from "./auth.ts";
import {
  COMPANION_BOOT_TTL_MS,
  makeCompanionSignIn,
  serveCompanionMessages,
} from "./companion-sign-in.ts";

const PORT = 4321;
const TOKEN = "a".repeat(64);
const KEY = "b".repeat(64);
const COOKIE = "c".repeat(64);

const signedIn = () => {
  const signIn = makeCompanionSignIn();
  const key = signIn.redeem(signIn.mint());
  if (key === undefined) throw new Error("the fresh boot token didn't redeem");
  return { signIn, key };
};

const options = (signIn: ReturnType<typeof makeCompanionSignIn>) => ({
  port: PORT,
  token: TOKEN,
  cookie: COOKIE,
  originKey: KEY,
  companion: signIn,
});

const request = (overrides: Partial<AuthRequest> = {}): AuthRequest => ({
  method: "GET",
  url: "/",
  headers: { host: `127.0.0.1:${PORT}` },
  cookies: { [tokenCookieName(PORT)]: COOKIE },
  ...overrides,
});

const withKey = (key: string, overrides: Partial<AuthRequest> = {}): AuthRequest =>
  request({
    ...overrides,
    headers: { host: `127.0.0.1:${PORT}`, [ORIGIN_KEY_HEADER]: key, ...overrides.headers },
  });

describe("the companion's sign-in", () => {
  it("boots once with its token, and not after the token's time is up", () => {
    let at = 0;
    const signIn = makeCompanionSignIn(() => at);
    const first = signIn.mint();
    const boot = authorize(options(signIn), request({ url: `/?boot=${first}`, cookies: {} }));
    expect(boot).toEqual({ kind: "companionBoot", token: first });
    expect(signIn.redeem(first)).toBeDefined();
    expect(signIn.redeem(first)).toBeUndefined();
    expect(
      authorize(options(signIn), request({ url: `/?boot=${first}`, cookies: {} })),
    ).toMatchObject({ kind: "reject", status: 401 });

    const second = signIn.mint();
    at += COMPANION_BOOT_TTL_MS;
    expect(signIn.bootMatches(second)).toBe(false);
    expect(signIn.redeem(second)).toBeUndefined();
  });

  it("reaches its own socket, by header or subprotocol", () => {
    const { signIn, key } = signedIn();
    expect(authorize(options(signIn), withKey(key, { url: COMPANION_SOCKET_PATH }))).toEqual({
      kind: "companion",
      key,
    });
    expect(
      authorize(
        options(signIn),
        request({
          url: COMPANION_SOCKET_PATH,
          headers: {
            host: `127.0.0.1:${PORT}`,
            "sec-websocket-protocol": `gram, ${ORIGIN_KEY_PROTOCOL}${key}`,
          },
        }),
      ),
    ).toEqual({ kind: "companion", key });
  });

  it("is refused the app's socket and every other route, and gets only the app's files", () => {
    const { signIn, key } = signedIn();
    expect(authorize(options(signIn), withKey(key, { url: "/ws" }))).toMatchObject({
      kind: "reject",
      status: 403,
    });
    for (const [method, url] of [
      ["POST", "/asks/answer"],
      ["POST", "/remote/enable"],
      ["POST", "/machines/join-link"],
      ["POST", "/threads/send"],
      ["POST", "/workspaces/export"],
      ["POST", "/attachments"],
    ] as const)
      expect(authorize(options(signIn), withKey(key, { method, url }))).toMatchObject({
        kind: "reject",
        status: 403,
      });
    expect(authorize(options(signIn), withKey(key, { url: "/remote/status" }))).toEqual({
      kind: "shell",
    });
  });

  it("is never the launch's: its key doesn't pass where the launch key does", () => {
    const { signIn, key } = signedIn();
    expect(authorize(options(signIn), withKey(KEY, { url: "/ws" }))).toEqual({ kind: "pass" });
    expect(authorize(options(signIn), withKey(key, { url: "/ws" })).kind).not.toBe("pass");
    expect(
      authorize(options(signIn), withKey(key, { method: "POST", url: "/remote/enable" })).kind,
    ).not.toBe("pass");
  });

  it("needs the launch cookie as well as its key", () => {
    const { signIn, key } = signedIn();
    expect(
      authorize(options(signIn), withKey(key, { url: COMPANION_SOCKET_PATH, cookies: {} })),
    ).toMatchObject({ kind: "reject", status: 401 });
  });

  it("ends on revoke or a new sign-in, telling the sockets open on it, even an ended key's", () => {
    const { signIn, key } = signedIn();
    const ended: string[] = [];
    signIn.onEnd(key, () => ended.push("first"));
    signIn.revoke();
    expect(ended).toEqual(["first"]);
    expect(signIn.keyMatches(key)).toBe(false);
    expect(authorize(options(signIn), withKey(key, { url: COMPANION_SOCKET_PATH }))).toMatchObject({
      kind: "reject",
    });

    const next = signIn.redeem(signIn.mint()) ?? "";
    signIn.onEnd(next, () => ended.push("second"));
    signIn.mint();
    expect(ended).toEqual(["first", "second"]);
    expect(signIn.keyMatches(next)).toBe(false);

    const stale: string[] = [];
    const current = signIn.redeem(signIn.mint()) ?? "";
    signIn.onEnd(next, () => stale.push("an ended key's socket"));
    expect(stale).toEqual(["an ended key's socket"]);
    expect(signIn.keyMatches(current)).toBe(true);

    const late: string[] = [];
    signIn.revoke();
    signIn.onEnd(current, () => late.push("ended already"));
    expect(late).toEqual(["ended already"]);
  });

  it("is minted only by the app over the parent port, and ended by it", () => {
    let listener: ((event: { readonly data: unknown }) => void) | undefined;
    const posted: unknown[] = [];
    const signIn = makeCompanionSignIn();
    serveCompanionMessages(
      {
        postMessage: (message) => posted.push(message),
        on: (_event, next) => {
          listener = next;
        },
      },
      signIn,
    );
    listener?.({ data: { type: "companion.signIn", id: "req-1" } });
    listener?.({ data: { type: "companion.signIn", id: "bad id!" } });
    listener?.({ data: { type: "companion.signIn" } });
    expect(posted).toHaveLength(1);
    const answer = posted[0] as { type: string; id: string; token: string };
    expect(answer).toMatchObject({ type: "companion.signedIn", id: "req-1" });
    const key = signIn.redeem(answer.token);
    expect(key).toBeDefined();
    listener?.({ data: { type: "companion.signOut" } });
    expect(signIn.keyMatches(key ?? "")).toBe(false);
  });
});
