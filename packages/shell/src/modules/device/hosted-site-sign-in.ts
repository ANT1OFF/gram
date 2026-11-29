import * as Schema from "effect/Schema";
import { dpopProof } from "./dpop.ts";
import { authorizedCall, type Failed, failed, type HostedCalls } from "./hosted.ts";

/**
 * The server's site, signed in, in its window (`docs/design/personal-device.md`, "The hosted site
 * window, as built"): the app is signed in there already, so main asks the server for a one-time
 * sign-in for one workspace (`site_session_endpoint`, `site:session`) and the window loads it,
 * rather than asking the person to sign in to the site a second time, which a window of the app
 * often can't do (a synced passkey is a browser's alone).
 */
export interface SiteSignIn {
  /** Where the window goes: on the server's origin, as the discovery's addresses are. */
  readonly url: string;
  /** The request's `Authorization` (the one-time token, bound to the device key) and its proof. */
  readonly extraHeaders: string;
}

/** What `site_session_endpoint` answers, as Gram reads it. */
export const SiteSignInAnswer = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
  token_type: Schema.String,
});

const SITE_SIGN_IN_WAIT_MS = 10_000;
const TOKEN = /^[\x21-\x7e]{16,2048}$/u;

const onOrigin = (address: string, origin: string): string | undefined => {
  if (address.length > 2048) return undefined;
  try {
    const url = new URL(address);
    return url.origin === origin && url.username === "" && url.password === "" && url.hash === ""
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A one-time sign-in to `origin`'s site for `workspaceId`, for its window to load, or undefined
 * when the server names no such address, the sign-in doesn't carry `site:session` (it was made
 * before the server offered it, or the person unticked it), or its answer isn't one Gram takes:
 * the window then opens the page as before. The proof is made here for `GET` of that address
 * and that token, so the token is good only from this machine, and only once.
 */
export const hostedSiteSignIn = async (
  calls: HostedCalls & { readonly origin: string; readonly workspaceId: string },
): Promise<SiteSignIn | undefined> => {
  const endpoint = calls.discovery.site_session_endpoint;
  if (endpoint === undefined || calls.keeper.signedOut()) return undefined;
  const response = await authorizedCall(
    calls.keeper,
    calls.key,
    "site:session",
    calls.fetch,
    "POST",
    endpoint,
    { workspaceId: calls.workspaceId },
    SITE_SIGN_IN_WAIT_MS,
  );
  if ("why" in response) return undefined;
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const decoded = Schema.decodeUnknownOption(SiteSignInAnswer)(
    await response.json().catch(() => undefined),
  );
  if (decoded._tag === "None") return undefined;
  const { url, token, token_type: type } = decoded.value;
  const address = onOrigin(url, calls.origin);
  if (address === undefined || !TOKEN.test(token) || type.toLowerCase() !== "dpop")
    return undefined;
  const proof = dpopProof(calls.key, {
    method: "GET",
    url: address,
    accessToken: token,
    now: Date.now(),
    ...(calls.keeper.nonce.value === undefined ? {} : { nonce: calls.keeper.nonce.value }),
  });
  return { url: address, extraHeaders: `Authorization: DPoP ${token}\nDPoP: ${proof}\n` };
};

/**
 * As the person signs out of `origin` here: ends every session the server's site holds for this
 * sign-in's windows (`POST site_session_endpoint/end`, `site:session`), before the sign-in is
 * dropped; the server ends the sign-in there with them. The app then closes those windows and
 * clears their partition whatever the server answered (`SiteWindows.forget`). Not ok, with why,
 * when it couldn't be asked or didn't answer that it ended them.
 */
export const signOutOfSite = async (
  calls: HostedCalls & { readonly origin: string },
): Promise<{ readonly ok: true } | Failed> => {
  const endpoint = calls.discovery.site_session_endpoint;
  let ended = endpoint === undefined;
  if (endpoint !== undefined && !calls.keeper.signedOut()) {
    const response = await authorizedCall(
      calls.keeper,
      calls.key,
      "site:session",
      calls.fetch,
      "POST",
      `${endpoint}/end`,
      {},
      SITE_SIGN_IN_WAIT_MS,
    ).catch(() => undefined);
    ended = response !== undefined && !("why" in response) && response.status === 200;
    if (response !== undefined && !("why" in response))
      await response.body?.cancel().catch(() => undefined);
  }
  return ended ? { ok: true } : failed(SITE_NOT_ENDED);
};

/** What the person is told when the server didn't confirm the end of its windows' sessions. */
export const SITE_NOT_ENDED =
  "Signed out here, but the server didn't confirm it ended this sign-in there. A copy of its window's sign-in could still work for up to 8 hours: revoke this computer's sign-in in the server's own settings to end it now.";
