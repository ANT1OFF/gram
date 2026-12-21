import type { HostedCompanionEvent } from "@gram/contracts";
import { RpcClientError } from "effect/rpc/RpcClientError";

import { resubscribing } from "../connection";
import { iterate, run, type RpcContext } from "../rpc-client";
import type { HostedCompanionApi, HostedCompanionFeedEvent } from "./types";

const unavailable = (error: unknown) => !(error instanceof RpcClientError);

/** `HostedCompanionApi` over the RPC client. */
export const hostedCompanionRpc = ({ client, connection }: RpcContext): HostedCompanionApi => ({
  hostedCompanions: async () => {
    try {
      return await run(client["hostedCompanion.targets"]());
    } catch (error) {
      if (unavailable(error)) return [];
      throw error;
    }
  },
  hostedCompanionFeed: ({ origin, workspaceId }, signal) =>
    resubscribing(
      (s) => dropping(iterate(client["hostedCompanion.watch"]({ origin, workspaceId }), s), s),
      connection,
      signal,
      { final: unavailable },
    ),
  tellHostedCompanion: (say) => run(client["hostedCompanion.send"](say)),
});

async function* dropping(
  events: AsyncIterable<HostedCompanionEvent>,
  signal: AbortSignal,
): AsyncGenerator<HostedCompanionFeedEvent> {
  try {
    yield* events;
  } catch (error) {
    if (!signal.aborted && !unavailable(error)) yield { type: "dropped" };
    throw error;
  }
  if (!signal.aborted) yield { type: "dropped" };
}
