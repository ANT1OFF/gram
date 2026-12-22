import { RpcClientError } from "effect/rpc/RpcClientError";

import { resubscribing } from "../connection";
import { iterate, run, type RpcContext } from "../rpc-client";
import type { SideChatsApi } from "./types";

const refused = (error: unknown) => !(error instanceof RpcClientError);

/** `SideChatsApi` over the RPC client. */
export const sideChatsRpc = ({ client, connection }: RpcContext): SideChatsApi => ({
  sideChatFeed: (threadId, signal) =>
    resubscribing((s) => iterate(client["sideChat.watch"]({ threadId }), s), connection, signal, {
      final: refused,
    }),
  askSideChat: (threadId, { text, about }) =>
    run(client["sideChat.ask"]({ threadId, text, ...(about === undefined ? {} : { about }) })),
  stopSideChat: (threadId) => run(client["sideChat.stop"]({ threadId })),
  clearSideChat: (threadId) => run(client["sideChat.clear"]({ threadId })),
});
