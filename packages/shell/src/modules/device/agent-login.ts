import { type KeyObject, randomBytes } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { agentLoginAttemptAddress, HostedAgentLoginStanding } from "@gram/contracts";
import type { HostedSiteAgentLogin } from "@gram/contracts/desktop-bridge";
import * as Schema from "effect/Schema";
import type { AgyLogin, AgyRead } from "./agent-login-read.ts";
import { dpopProof } from "./dpop.ts";
import type { AccountShown } from "./hosted-account.ts";
import { readBounded } from "./hosted.ts";

/**
 * A hosted site's `sendAgentLogin`, after its window's call was taken (`site-window.ts`) and the
 * server names the agent: reads the agent's login on this computer, asks the person in a dialog
 * the app draws itself, and only then sends the few fields the server keeps to the server's own
 * import address, over the site window's session with a proof of this machine's key for that
 * request and that body. It follows the attempt there, and answers the page how it ended, never
 * the login. Nothing is kept: the login lives in this call only, and its body's bytes are zeroed
 * once sent.
 */

/** What the dialog names: the server, the account there, and the account the login is for. */
export interface AgentLoginFacts {
  /** What the server calls itself. */
  readonly server: string;
  /** The server's host. */
  readonly host: string;
  /** The organisation of the workspace the window is for, as the server named it. */
  readonly organisation: string;
  /** The person the app's sign-in there is for, as the server answered just now. */
  readonly person: AccountShown;
  /** The Google account, as the login's own store names it. */
  readonly email: string;
}

/** A request on the site window's own session: its cookie, nobody else's. */
export type SiteFetch = (
  url: string,
  init: {
    readonly method: "GET" | "POST";
    readonly headers: Record<string, string>;
    readonly body?: Uint8Array<ArrayBuffer>;
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

/** What the person chose in the dialog, or `"refused"` when it couldn't be shown to them. */
export type AgentLoginConfirmed = boolean | "refused";

export interface AgentLoginImport {
  readonly origin: string;
  readonly endpoints: { readonly import: string; readonly attempt: string };
  readonly key: KeyObject;
  /** The server's last `DPoP-Nonce`, shared with the device's other calls. */
  readonly nonce: { value?: string };
  readonly facts: Omit<AgentLoginFacts, "email" | "person">;
  /**
   * Who the app's sign-in there is for, read from the server with that sign-in before anything
   * here is read; undefined when it can't say, and then nothing is.
   */
  readonly account: () => Promise<AccountShown | undefined>;
  readonly read: () => Promise<AgyRead>;
  /**
   * Shows the dialog; true only when the person chose to send, and `"refused"` when it wasn't shown
   * because the page's window no longer had the person's focus, the page was gone, or `still` (the
   * sign-in and the page as they were) no longer held as the dialog was about to open.
   */
  readonly confirm: (facts: AgentLoginFacts, still: () => boolean) => Promise<AgentLoginConfirmed>;
  readonly fetch: SiteFetch;
  /**
   * Whether the call may still go on: the page that asked is still there as it was, and the app is
   * still signed in to the server as the same person. Asked before the dialog and before sending.
   */
  readonly current: () => boolean;
  /**
   * Whether the attempt is still worth following once sent: the page that asked is still there to
   * be answered and the app still signed in as the same person. Asked before every look.
   */
  readonly there: () => boolean;
  /** Whether the page's window has the person's focus: asked once, before anything is read. */
  readonly focused: () => boolean;
  readonly elapsed?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly attemptId?: () => string;
}

/**
 * How long Gram gives an import, from sending it to its last answer, every wait and retry
 * included. A server may check the login on a machine it first has to start, and ends an attempt
 * with no result itself, before this.
 */
export const AGENT_LOGIN_FOLLOW_MS = 500_000;
/** How often it asks. */
export const AGENT_LOGIN_POLL_MS = 2_000;
/** The most an import's body may be. */
export const AGENT_LOGIN_BODY_MOST = 8 * 1024;
const REQUEST_WAIT_MS = 15_000;

const outcome = (value: Exclude<HostedSiteAgentLogin["outcome"], "connected">) =>
  ({ outcome: value }) as const;

const ended = (standing: string, email: string): HostedSiteAgentLogin => {
  switch (standing) {
    case "connected":
      return { outcome: "connected", email };
    case "didnt-work":
    case "other-account":
    case "workspace":
    case "not-allowed":
      return outcome(standing);
    default:
      return outcome("unavailable");
  }
};

const errorOf = (body: unknown): string => {
  const error: unknown =
    typeof body === "object" && body !== null && "error" in body ? body.error : "";
  return typeof error === "string" ? error : "";
};

const refusedBy = (status: number, error: string): HostedSiteAgentLogin => {
  if (
    status === 403 &&
    (error === "not_allowed" || error === "forbidden" || error === "import_disabled")
  )
    return outcome("not-allowed");
  if (status === 422 && error === "not_personal") return outcome("workspace");
  if (status === 422 && error === "not_a_login") return outcome("didnt-work");
  return outcome("unavailable");
};

const NONCE = /^[\x21-\x7e]{1,256}$/u;

/** The most an answer about an agent login may be, the account it goes to included. */
export const AGENT_LOGIN_ANSWER_MOST_BYTES = 16 * 1024;

const readJson = async (response: Response): Promise<unknown> => {
  const text = await readBounded(response, AGENT_LOGIN_ANSWER_MOST_BYTES);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The body an import sends: the attempt, and the three fields of the smallest store `agy` takes. */
export const agentLoginBody = (attemptId: string, login: AgyLogin): Buffer<ArrayBuffer> =>
  Buffer.from(
    JSON.stringify({
      attemptId,
      auth: {
        token: { refresh_token: login.refreshToken, token_type: login.tokenType },
        auth_method: login.authMethod,
      },
    }),
    "utf8",
  );

export const importAgentLogin = async (
  options: AgentLoginImport,
): Promise<HostedSiteAgentLogin> => {
  const elapsed = options.elapsed ?? (() => performance.now());
  const wait = options.wait ?? ((ms: number) => setTimeout(ms));
  const person = await options.account().catch(() => undefined);
  if (person === undefined) return outcome("unavailable");
  if (!options.current() || !options.focused()) return outcome("refused");
  const read = await options.read().catch((): AgyRead => ({ missing: "unreadable" }));
  if ("missing" in read) return outcome(read.missing);
  let login: AgyLogin | undefined = read.found;
  const email = login.email;
  if (email === undefined) return outcome("unreadable");
  if (login.authMethod !== "consumer") return outcome("workspace");
  if (!options.current()) return outcome("refused");
  const sending = await options
    .confirm({ ...options.facts, person, email }, options.current)
    .catch((): AgentLoginConfirmed => "refused");
  if (sending === "refused") return outcome("refused");
  if (!sending) return outcome("declined");
  if (!options.current()) return outcome("refused");

  const attemptId = options.attemptId?.() ?? randomBytes(24).toString("base64url");
  let body: Buffer<ArrayBuffer> | undefined = agentLoginBody(attemptId, login);
  login = undefined;
  if (body.length > AGENT_LOGIN_BODY_MOST) {
    body.fill(0);
    return outcome("unreadable");
  }

  const deadline = elapsed() + AGENT_LOGIN_FOLLOW_MS;
  const send = async (
    method: "GET" | "POST",
    url: string,
    whileStill: () => boolean,
    payload?: Buffer<ArrayBuffer>,
  ): Promise<{ readonly status: number; readonly body: unknown } | "stopped" | undefined> => {
    for (let round = 0; round < 2; round += 1) {
      const left = Math.floor(deadline - elapsed());
      if (left < 1) return undefined;
      if (!whileStill()) return "stopped";
      const signal = AbortSignal.timeout(Math.min(REQUEST_WAIT_MS, left));
      const headers: Record<string, string> = {
        accept: "application/json",
        "cache-control": "no-store",
        origin: options.origin,
        dpop: dpopProof(options.key, {
          method,
          url,
          now: Date.now(),
          ...(options.nonce.value === undefined ? {} : { nonce: options.nonce.value }),
          ...(payload === undefined ? {} : { body: payload }),
        }),
        ...(payload === undefined ? {} : { "content-type": "application/json" }),
      };
      let response: Response;
      let answer: unknown;
      try {
        response = await options.fetch(url, {
          method,
          headers,
          ...(payload === undefined ? {} : { body: payload }),
          signal,
        });
        answer = await readJson(response);
      } catch {
        return undefined;
      }
      const nonce = response.headers.get("dpop-nonce");
      const fresh = nonce !== null && NONCE.test(nonce) ? nonce : undefined;
      if (fresh !== undefined) options.nonce.value = fresh;
      if (
        response.status === 401 &&
        errorOf(answer) === "use_dpop_nonce" &&
        fresh !== undefined &&
        round === 0
      )
        continue;
      return { status: response.status, body: answer };
    }
    return undefined;
  };

  let answer: Awaited<ReturnType<typeof send>>;
  try {
    answer = await send("POST", options.endpoints.import, options.current, body);
  } finally {
    body.fill(0);
    body = undefined;
  }
  if (answer === "stopped" || answer === undefined) return outcome("unavailable");
  if (answer.status !== 200 && answer.status !== 202)
    return refusedBy(answer.status, errorOf(answer.body));

  const attempt = agentLoginAttemptAddress(options.endpoints.attempt, attemptId);
  for (;;) {
    const answered = answer?.status === 200 || answer?.status === 202;
    const standing = Schema.decodeUnknownOption(HostedAgentLoginStanding)(
      answered ? answer?.body : undefined,
    );
    if (standing._tag === "Some") {
      if (standing.value.state === "done") return ended(standing.value.outcome, email);
      if (standing.value.state === "cancelled") return outcome("unavailable");
    } else if (
      answer !== undefined &&
      answer.status >= 400 &&
      answer.status < 500 &&
      answer.status !== 429
    )
      return outcome("unavailable");
    if (deadline - elapsed() <= AGENT_LOGIN_POLL_MS || !options.there())
      return outcome("unavailable");
    await wait(AGENT_LOGIN_POLL_MS);
    const looked = await send("GET", attempt, options.there);
    if (looked === "stopped") return outcome("unavailable");
    answer = looked;
  }
};
