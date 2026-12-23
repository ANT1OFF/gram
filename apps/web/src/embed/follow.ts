import { GramRpcs, ThreadId, type GramUIMessage } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as RpcClient from "effect/rpc/RpcClient";
import * as Socket from "effect/socket/Socket";

import { createConnectionMonitor } from "@/api/connection";
import { rpcProtocolLayer } from "@/api/rpc-protocol";
import { threadsRpc } from "@/api/threads/rpc";
import type { ThreadsApi } from "@/api/threads/types";
import { createThreadFeed } from "@/stores/thread-feed";

import type { FollowedMessage, FollowTurn } from "./contract";

const GIVES_UP_AFTER = 3;

export type OpenFeed = Pick<ThreadsApi, "threadFeed" | "threadHistory">;

const isThreadId = Schema.is(ThreadId);

/** The turn a conversation is on, from the message that began it, its subagents' messages left out. */
export function turnIn(messages: readonly GramUIMessage[]): readonly GramUIMessage[] {
  const began = messages.findLastIndex(
    ({ role, metadata }) => role === "user" && metadata?.delivery === undefined,
  );
  return messages
    .slice(Math.max(0, began))
    .filter(({ metadata }) => metadata?.parentToolUseId === undefined);
}

/** Follows `threadId` through `api` until `signal` aborts or the feed ends. */
export async function followThrough(
  api: OpenFeed,
  threadId: string,
  signal: AbortSignal,
  onTurn: (messages: readonly FollowedMessage[]) => void,
): Promise<void> {
  if (!isThreadId(threadId)) return;
  const feed = createThreadFeed({
    onError: (error) => console.warn("followed thread", error),
    history: (before) => api.threadHistory(threadId, before),
  });
  let told: readonly GramUIMessage[] | undefined;
  const stop = feed.store.subscribe(({ phase, messages }) => {
    if (signal.aborted || phase !== "live" || messages === told) return;
    told = messages;
    onTurn(turnIn(messages));
  });
  try {
    for await (const event of api.threadFeed(threadId, signal, feed.resume)) feed.apply(event);
  } finally {
    stop();
    feed.dispose();
  }
}

/**
 * The turn a thread is on as it is written, for a page that shows it without the app: one socket, held only
 * while it is followed. Ends quietly when the server can't be reached a few times in a row.
 */
export const followTurn: FollowTurn = async ({ socket, threadId, signal, onTurn }) => {
  const connection = createConnectionMonitor();
  const ended = new AbortController();
  const until = AbortSignal.any([signal, ended.signal]);
  connection.subscribe(() => {
    if ((connection.get().attempt ?? 0) >= GIVES_UP_AFTER) ended.abort();
  });
  const scope = await Effect.runPromise(Scope.make());
  try {
    const context = await Effect.runPromise(
      Layer.buildWithScope(
        rpcProtocolLayer(
          Socket.layerWebSocket(socket).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
          connection,
        ),
        scope,
      ),
    );
    const client = await Effect.runPromise(
      RpcClient.make(GramRpcs, { disableTracing: true }).pipe(
        Effect.provideContext(context),
        Effect.provideService(Scope.Scope, scope),
      ),
    );
    await followThrough(threadsRpc({ client, connection }), threadId, until, onTurn);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};
