import type { GramRpcs } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as RpcClient from "effect/rpc/RpcClient";
import { RpcClientError } from "effect/rpc/RpcClientError";
import * as Stream from "effect/Stream";

import { sleep } from "@/lib/sleep";

import { RECONNECT_WAIT_MS, resubscribing, type ConnectionControl } from "./connection";
import { tagOf } from "./errors";

type GramClient = RpcClient.FromGroup<typeof GramRpcs, RpcClientError>;

/** What a domain's RPC factory builds its slice of the `Api` from. */
export interface RpcContext {
  readonly client: GramClient;
  /** The socket's state; feeds resubscribe through it when the socket drops. */
  readonly connection: ConnectionControl;
}

const underWay = new Set<symbol>();
const counted = async <A>(call: () => Promise<A>): Promise<A> => {
  const mine = Symbol("call");
  underWay.add(mine);
  try {
    return await call();
  } finally {
    underWay.delete(mine);
  }
};

/**
 * Waits until every call has its answer, at most a minute: closing the socket stops what the
 * server is doing for one. A thread is made in one call and gets its message in the next, so it
 * looks again shortly after the last.
 */
export async function callsAnswered(longestMs = 60_000, lookEveryMs = 100): Promise<void> {
  const over = AbortSignal.timeout(longestMs);
  do await sleep(lookEveryMs);
  while (underWay.size > 0 && !over.aborted);
}

/**
 * Runs an RPC call, rejecting with the contract's tagged error itself rather than a wrapper.
 * `signal` interrupts the call, and with it the server's handler.
 */
export const run = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal): Promise<A> =>
  counted(async () => {
    const exit = await Effect.runPromiseExit(effect, signal === undefined ? undefined : { signal });
    if (Exit.isSuccess(exit)) return exit.value;
    throw Cause.squash(exit.cause);
  });

/** Only message RPCs have durable receipts and may be replayed after a lost socket reply.
 * The Effect (and its client message id) is constructed once, outside this retry loop. */
export const runMessage = <A, E>(
  effect: Effect.Effect<A, E>,
  connection: ConnectionControl,
): Promise<A> =>
  counted(async () => {
    const abort = AbortSignal.timeout(RECONNECT_WAIT_MS);
    for (;;) {
      try {
        return await run(effect);
      } catch (error) {
        if (
          !(error instanceof RpcClientError) ||
          !error.reason._tag.startsWith("Socket") ||
          abort.aborted ||
          connection.get().status === "expired"
        )
          throw error;
        await connection.wait(500, abort);
        if (abort.aborted || connection.get().status === "expired") throw error;
      }
    }
  });

/** Adapts a Stream to an AsyncIterable that interrupts the stream (and the server fiber) on abort. */
export async function* iterate<A, E>(
  stream: Stream.Stream<A, E>,
  signal: AbortSignal,
): AsyncGenerator<A> {
  const iterator = Stream.toAsyncIterable(stream)[Symbol.asyncIterator]();
  const aborted = new Promise<IteratorResult<A>>((resolve) => {
    if (signal.aborted) resolve({ done: true, value: undefined });
    signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), {
      once: true,
    });
  });
  try {
    while (true) {
      const result = await Promise.race([iterator.next(), aborted]);
      if (result.done) return;
      yield result.value;
    }
  } finally {
    await iterator.return?.();
  }
}

const FINAL_TAGS: readonly unknown[] = ["NotFound", "NotImplemented"];

/**
 * `resubscribing` for a stream whose subject can go away: a `NotFound` ends it for good instead of
 * counting as a dropped connection, which would hold the reconnect banner up over a removed
 * workspace. The same for a server that doesn't serve the stream at all.
 */
export async function* untilGone<T>(
  open: (signal: AbortSignal) => AsyncIterable<T>,
  monitor: Parameters<typeof resubscribing>[1],
  signal: AbortSignal,
  final?: (error: unknown) => boolean,
): AsyncGenerator<T> {
  const gone = new AbortController();
  const either = AbortSignal.any([signal, gone.signal]);
  yield* resubscribing(
    async function* (s) {
      try {
        yield* open(s);
      } catch (error) {
        if (!FINAL_TAGS.includes(tagOf(error))) throw error;
        gone.abort();
      }
    },
    monitor,
    either,
    final === undefined ? {} : { final },
  );
}
