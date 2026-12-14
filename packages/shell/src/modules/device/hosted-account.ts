import { HostedAccount } from "@gram/contracts";
import * as Schema from "effect/Schema";
import { AGENT_LOGIN_ANSWER_MOST_BYTES } from "./agent-login.ts";
import { authorizedCall, type HostedCalls, readBounded } from "./hosted.ts";

/** Who a sign-in is for, as the app shows them: the server's name for them and their address. */
export interface AccountShown {
  readonly name: string;
  readonly email?: string;
}

const ACCOUNT_WAIT_MS = 10_000;

/**
 * Who the app's sign-in to a server is for, read now from its `account_endpoint` with that
 * sign-in, or undefined when the server names no such address, doesn't answer, or answers for
 * anyone but the sign-in's own subject. Never taken from a page.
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
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(HostedAccount))(
    (await readBounded(response, AGENT_LOGIN_ANSWER_MOST_BYTES)) ?? "",
  );
  if (decoded._tag === "None" || decoded.value.sub !== calls.keeper.subject) return undefined;
  const { name, email } = decoded.value;
  return { name, ...(email === undefined || email === "" ? {} : { email }) };
};
