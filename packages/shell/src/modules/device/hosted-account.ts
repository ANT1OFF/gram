import { HostedAccount } from "@gram/contracts";
import * as Schema from "effect/Schema";
import { AGENT_LOGIN_ANSWER_MOST_BYTES } from "./agent-login.ts";
import { EMAIL } from "./agent-login-read.ts";
import { authorizedCall, type HostedCalls, readBounded } from "./hosted.ts";

/**
 * Who a sign-in is for, as the app shows them: their id there, which the server answered for the
 * sign-in's own subject, the server's name for them, and the address the server has for them.
 */
export interface AccountShown {
  readonly sub: string;
  readonly name: string;
  readonly email?: string;
}

const ACCOUNT_WAIT_MS = 10_000;

const cacheControl = (response: Response): string => response.headers.get("cache-control") ?? "";

/**
 * Who the app's sign-in to a server is for, read now from its `account_endpoint` with that
 * sign-in, or undefined when the server names no such address, doesn't answer, answers for anyone
 * but the sign-in's own subject, gives a name with no letter or digit in it or an address that isn't one,
 * or lets the answer be kept (it must say `no-store`). Never taken from a page.
 */
export const hostedAccount = async (calls: HostedCalls): Promise<AccountShown | undefined> => {
  const endpoint = calls.discovery.account_endpoint;
  if (endpoint === undefined || calls.keeper.signedOut()) return undefined;
  const response = await authorizedCall(
    calls.keeper,
    calls.key,
    "workspaces",
    calls.fetch,
    "GET",
    endpoint,
    undefined,
    ACCOUNT_WAIT_MS,
  ).catch(() => undefined);
  if (response === undefined || "why" in response) return undefined;
  if (response.status !== 200 || !/(?:^|,)\s*no-store\s*(?:,|$)/iu.test(cacheControl(response))) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(HostedAccount))(
    (await readBounded(response, AGENT_LOGIN_ANSWER_MOST_BYTES)) ?? "",
  );
  if (decoded._tag === "None" || decoded.value.sub !== calls.keeper.subject) return undefined;
  const { sub, name } = decoded.value;
  const email = decoded.value.email?.trim() ?? "";
  if (!/[\p{L}\p{N}]/u.test(name)) return undefined;
  if (email !== "" && (email.length > 254 || !EMAIL.test(email))) return undefined;
  return { sub, name, ...(email === "" ? {} : { email }) };
};
