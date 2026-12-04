import { isSpendCap, type ThreadError, type ThreadId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type { ThreadWaitsShape } from "../waits/service.ts";
import { SPEND_CAP_WAIT_TITLE } from "./thread-error.ts";

const logged = (what: string, threadId: ThreadId) =>
  Effect.catchCause((cause: Cause.Cause<unknown>) =>
    Effect.logWarning(what).pipe(Effect.annotateLogs({ threadId, cause: Cause.pretty(cause) })),
  );

/**
 * Keeps a thread's Waiting on you in step with a spend cap that stopped it (`isSpendCap` with the
 * deployment's `action`): one `action` item linking where the cap is raised while the failure
 * stands, the same item updated by a later refusal, settled once the failure is gone.
 */
export const followSpendCap = (
  waits: ThreadWaitsShape,
  threadId: ThreadId,
  before: ThreadError | undefined,
  next: ThreadError | undefined,
  at: number,
): Effect.Effect<void> => {
  const was = before?.action?.url;
  const now = next !== undefined && isSpendCap(next) ? next.action : undefined;
  const openFor = (url: string) =>
    Effect.map(waits.open(threadId), (items) =>
      items.find((item) => item.kind === "action" && item.link === url),
    );
  const settle =
    was === undefined || was === now?.url
      ? Effect.void
      : Effect.gen(function* () {
          const open = yield* openFor(was);
          if (open !== undefined)
            yield* waits.resolve(threadId, open.id, { by: "agent", at, ending: "done" });
        }).pipe(logged("couldn't settle the spend cap's Waiting on you item", threadId));
  const raise =
    now === undefined || next === undefined
      ? Effect.void
      : Effect.gen(function* () {
          const open = yield* openFor(now.url);
          yield* waits.put(
            threadId,
            {
              kind: "action",
              title: SPEND_CAP_WAIT_TITLE,
              body: next.text,
              link: now.url,
              ...(open === undefined ? {} : { id: open.id }),
            },
            "agent",
          );
        }).pipe(logged("couldn't put the spend cap on Waiting on you", threadId));
  return was === undefined && now === undefined
    ? Effect.void
    : waits.aside(Effect.andThen(settle, raise));
};
