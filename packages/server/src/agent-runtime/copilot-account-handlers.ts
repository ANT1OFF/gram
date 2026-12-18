import { NotImplemented } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { Handlers } from "../rpc/handlers/common.ts";
import { CopilotAccounts } from "./copilot-account.ts";

const missing = (rpc: string) => Effect.fail(new NotImplemented({ rpc }));

/**
 * `agentRuntime.copilot*`: Copilot's sign-in in Gram. Without `CopilotAccounts` (headless, the
 * fake agent, handler tests) every one is `NotImplemented`.
 */
export const copilotAccountHandlers = Effect.gen(function* () {
  const accounts = yield* Effect.serviceOption(CopilotAccounts);
  if (Option.isNone(accounts)) {
    return {
      "agentRuntime.copilotAccount": () => missing("agentRuntime.copilotAccount"),
      "agentRuntime.watchCopilotAccount": () =>
        Stream.fail(new NotImplemented({ rpc: "agentRuntime.watchCopilotAccount" })),
      "agentRuntime.copilotSignIn": () => missing("agentRuntime.copilotSignIn"),
      "agentRuntime.copilotConsent": () => missing("agentRuntime.copilotConsent"),
      "agentRuntime.copilotCancelSignIn": () => missing("agentRuntime.copilotCancelSignIn"),
      "agentRuntime.copilotSignOut": () => missing("agentRuntime.copilotSignOut"),
    } satisfies Partial<Handlers>;
  }
  const account = accounts.value;
  return {
    "agentRuntime.copilotAccount": () => account.get,
    "agentRuntime.watchCopilotAccount": () => account.watch,
    "agentRuntime.copilotSignIn": ({ download }) => account.signIn(download),
    "agentRuntime.copilotConsent": ({ allowPlaintext }) => account.consent(allowPlaintext),
    "agentRuntime.copilotCancelSignIn": () => account.cancel,
    "agentRuntime.copilotSignOut": () => account.signOut,
  } satisfies Partial<Handlers>;
});
