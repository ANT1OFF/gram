import {
  fieldsOf,
  InvalidState,
  type MessageStatus,
  ThreadNotFound,
  type ThreadId,
} from "@gram/contracts";
import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";
import type { SqlClient, SqlError } from "../platform/unstable.ts";

const decodeOutcome = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ ok: Schema.Boolean, value: Schema.optionalKey(Schema.Unknown) }),
  ),
);

/** Per thread: bounds responses plus unfinished work, not permanent identity tombstones. */
export const MESSAGE_RECEIPT_LIMIT = 1024;

interface ReceiptRow {
  fingerprint: string;
  outcome: string | null;
}

/**
 * Reserve before touching the agent, finish before acknowledging. Work belongs to the store
 * scope, so a dropped socket cannot cancel it; shutting down the server still can. A crash can
 * leave an uncertain reservation: refuse its retry instead of guessing that an external agent
 * didn't take the input. Completed results survive boot. `standing` says where the message sent
 * under an id stands, without sending it (`MessageStatus`).
 */
export const makeMessageReceipts = (
  sql: SqlClient.SqlClient,
  scope: Scope.Scope,
  commitReservation: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E | SqlError, R>,
) => {
  const locks = new Map<string, { semaphore: Semaphore.Semaphore; refs: number }>();
  const receipt = <A, E, R>(
    threadId: ThreadId,
    clientMessageId: string,
    request: unknown,
    success: Schema.Codec<A, unknown>,
    error: Schema.Codec<E, unknown>,
    action: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | InvalidState | ThreadNotFound, R> =>
    Effect.suspend(() => {
      const key = JSON.stringify([threadId, clientMessageId]);
      const lock = locks.get(key) ?? { semaphore: Semaphore.makeUnsafe(1), refs: 0 };
      locks.set(key, lock);
      lock.refs++;
      const fingerprint = createHash("sha256").update(JSON.stringify(request)).digest("hex");
      const run = Effect.gen(function* () {
        const prior = yield* commitReservation(
          Effect.gen(function* () {
            const [row] = yield* sql<ReceiptRow>`SELECT fingerprint, outcome FROM message_receipts
            WHERE thread_id = ${threadId} AND client_message_id = ${clientMessageId}`;
            if (row !== undefined) return row;
            const [thread] = yield* sql`SELECT id FROM threads WHERE id = ${threadId}`;
            if (thread === undefined) return yield* new ThreadNotFound({ threadId });
            const [pending] = yield* sql<{
              count: number;
            }>`SELECT COUNT(*) AS count FROM message_receipts
            WHERE thread_id = ${threadId} AND outcome IS NULL AND retired = 0`;
            const room = MESSAGE_RECEIPT_LIMIT - Number(pending!.count) - 1;
            if (room < 0)
              return yield* new InvalidState({
                threadId,
                message:
                  "Too many unfinished message requests; inspect the thread before sending again.",
              });
            yield* sql`UPDATE message_receipts SET outcome = NULL, retired = 1 WHERE seq IN (
            SELECT seq FROM message_receipts WHERE thread_id = ${threadId} AND outcome IS NOT NULL
            ORDER BY seq DESC LIMIT -1 OFFSET ${room})`;
            yield* sql`INSERT INTO message_receipts (thread_id, client_message_id, fingerprint)
            VALUES (${threadId}, ${clientMessageId}, ${fingerprint})`;
            return undefined;
          }),
        ).pipe(Effect.catchTag("SqlError", Effect.die));
        if (prior !== undefined) {
          if (prior.fingerprint !== fingerprint)
            return yield* new InvalidState({
              threadId,
              message: "This client message id was already used for different input.",
            });
          if (prior.outcome === null)
            return yield* new InvalidState({
              threadId,
              message:
                "This message may already have been delivered. Its result is unavailable; inspect the thread before sending again.",
            });
          const outcome = decodeOutcome(prior.outcome);
          return outcome.ok
            ? Schema.decodeUnknownSync(success)(outcome.value)
            : yield* Effect.fail(Schema.decodeUnknownSync(error)(outcome.value));
        }
        const outcome = yield* action.pipe(
          Effect.match({
            onSuccess: (value) => ({ ok: true, value: Schema.encodeSync(success)(value) }),
            onFailure: (value) => ({ ok: false, value: Schema.encodeSync(error)(value) }),
          }),
        );
        yield* sql`UPDATE message_receipts SET outcome = ${JSON.stringify(outcome)}
          WHERE thread_id = ${threadId} AND client_message_id = ${clientMessageId}`.pipe(
          Effect.orDie,
        );
        return outcome.ok
          ? Schema.decodeUnknownSync(success)(outcome.value)
          : yield* Effect.fail(Schema.decodeUnknownSync(error)(outcome.value));
      });
      return lock.semaphore.withPermit(run).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (--lock.refs === 0) locks.delete(key);
          }),
        ),
      );
    }).pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join));

  const standing = (threadId: ThreadId, clientMessageId: string): Effect.Effect<MessageStatus> =>
    Effect.gen(function* () {
      const [row] = yield* sql<ReceiptRow>`SELECT fingerprint, outcome FROM message_receipts
        WHERE thread_id = ${threadId} AND client_message_id = ${clientMessageId}`;
      const underWay = locks.has(JSON.stringify([threadId, clientMessageId]));
      if (row === undefined) return { state: underWay ? "underWay" : "none" } as const;
      if (row.outcome === null) return { state: underWay ? "underWay" : "unfinished" } as const;
      const outcome = decodeOutcome(row.outcome);
      const refusal = fieldsOf(outcome.value);
      if (outcome.ok || refusal.get("kept") !== undefined) return { state: "taken" } as const;
      const message = refusal.get("message");
      return {
        state: "refused",
        ...(typeof message === "string" ? { message } : {}),
      } as const;
    }).pipe(Effect.orDie);
  return Object.assign(receipt, { standing });
};
