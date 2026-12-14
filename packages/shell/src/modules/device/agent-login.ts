import { type KeyObject, randomBytes } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { agentLoginAttemptAddress, HostedAgentLoginStanding } from "@gram/contracts";
import type { HostedSiteAgentLogin } from "@gram/contracts/desktop-bridge";
import * as Schema from "effect/Schema";
import type { AgyLogin, AgyRead } from "./agent-login-read.ts";
import { dpopProof } from "./dpop.ts";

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
  /** The Google account, as the login's own store names it. */
  readonly email?: string;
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

export interface AgentLoginImport {
  readonly origin: string;
  readonly endpoints: { readonly import: string; readonly attempt: string };
  readonly key: KeyObject;
  /** The server's last `DPoP-Nonce`, shared with the device's other calls. */
  readonly nonce: { value?: string };
  readonly facts: Omit<AgentLoginFacts, "email">;
  readonly read: () => Promise<AgyRead>;
  /** Shows the dialog; true only when the person chose to send. */
  readonly confirm: (facts: AgentLoginFacts) => Promise<boolean>;
  readonly fetch: SiteFetch;
  readonly elapsed?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly attemptId?: () => string;
}

/** How long Gram follows an attempt, from the import: the server ends one at 140 seconds. */
export const AGENT_LOGIN_FOLLOW_MS = 150_000;
/** How often it asks. */
export const AGENT_LOGIN_POLL_MS = 2_000;
/** The most an import's body may be. */
export const AGENT_LOGIN_BODY_MOST = 8 * 1024;
const REQUEST_WAIT_MS = 15_000;

const outcome = (value: Exclude<HostedSiteAgentLogin["outcome"], "connected">) =>
  ({ outcome: value }) as const;

const ended = (standing: string, email: string | undefined): HostedSiteAgentLogin => {
  switch (standing) {
    case "connected":
      return { outcome: "connected", ...(email === undefined ? {} : { email }) };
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

const readJson = async (response: Response): Promise<unknown> => {
  const text = await response.text().catch(() => "");
  if (text.length > 16 * 1024) return undefined;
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
  const read = await options.read().catch((): AgyRead => ({ missing: "unreadable" }));
  if ("missing" in read) return outcome(read.missing);
  let login: AgyLogin | undefined = read.found;
  const email = login.email;
  if (login.authMethod !== "consumer") return outcome("workspace");
  const sending = await options
    .confirm({ ...options.facts, ...(email === undefined ? {} : { email }) })
    .catch(() => false);
  if (!sending) return outcome("declined");

  const attemptId = options.attemptId?.() ?? randomBytes(24).toString("base64url");
  let body: Buffer<ArrayBuffer> | undefined = agentLoginBody(attemptId, login);
  login = undefined;
  if (body.length > AGENT_LOGIN_BODY_MOST) {
    body.fill(0);
    return outcome("unreadable");
  }

  const send = async (
    method: "GET" | "POST",
    url: string,
    payload?: Buffer<ArrayBuffer>,
  ): Promise<{ readonly status: number; readonly body: unknown } | undefined> => {
    for (let round = 0; round < 2; round += 1) {
      const signal = AbortSignal.timeout(REQUEST_WAIT_MS);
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
      try {
        response = await options.fetch(url, {
          method,
          headers,
          ...(payload === undefined ? {} : { body: payload }),
          signal,
        });
      } catch {
        return undefined;
      }
      const nonce = response.headers.get("dpop-nonce");
      const fresh = nonce !== null && NONCE.test(nonce) ? nonce : undefined;
      if (fresh !== undefined) options.nonce.value = fresh;
      const answer = await readJson(response);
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

  const started = elapsed();
  let answer: Awaited<ReturnType<typeof send>>;
  try {
    answer = await send("POST", options.endpoints.import, body);
  } finally {
    body.fill(0);
    body = undefined;
  }
  if (answer === undefined) return outcome("unavailable");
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
    if (elapsed() - started + AGENT_LOGIN_POLL_MS > AGENT_LOGIN_FOLLOW_MS)
      return outcome("unavailable");
    await wait(AGENT_LOGIN_POLL_MS);
    answer = await send("GET", attempt);
  }
};
