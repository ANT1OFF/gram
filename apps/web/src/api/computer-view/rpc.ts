import type { ComputerViewEvent } from "@gram/contracts";
import { RpcClientError } from "effect/rpc/RpcClientError";

import { resubscribing } from "../connection";
import { iterate, run, type RpcContext } from "../rpc-client";
import type { ComputerViewApi, ComputerViewFeedEvent } from "./types";

const unavailable = (error: unknown) => !(error instanceof RpcClientError);

/** `ComputerViewApi` over the RPC client. */
export const computerViewRpc = ({ client, connection }: RpcContext): ComputerViewApi => ({
  computerViewFeed: (signal, frames = true) =>
    resubscribing(
      (s) => dropping(iterate(client["computerView.subscribe"]({ frames }), s), s),
      connection,
      signal,
      { final: unavailable },
    ),
  computerViewStop: (threadId) => run(client["computerView.stop"]({ threadId })),
});

async function* dropping(
  events: AsyncIterable<ComputerViewEvent>,
  signal: AbortSignal,
): AsyncGenerator<ComputerViewFeedEvent> {
  try {
    yield* events;
  } catch (error) {
    if (!signal.aborted && !unavailable(error)) yield { type: "dropped" };
    throw error;
  }
  if (!signal.aborted) yield { type: "dropped" };
}
