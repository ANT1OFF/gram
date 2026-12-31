import type { ThreadId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { REOPEN_MS } from "./budgets.ts";

/** How long a reopened session at rest is waited for before it counts as not opened. */
export const REOPEN_WITHIN = Duration.millis(REOPEN_MS);

const OPEN: ReadonlySet<string> = new Set(["idle", "running", "needsApproval", "needsInput"]);

/** Whether a session asked to open again did, within `REOPEN_WITHIN`. */
export const sessionOpened = (
  runtimes: Partial<Pick<ThreadRuntimesShape, "summaryOf">>,
  threadId: ThreadId,
): Effect.Effect<boolean> => {
  if (runtimes.summaryOf === undefined) return Effect.succeed(true);
  return runtimes.summaryOf(threadId).pipe(
    Effect.map((summary) => summary?.status),
    Effect.flatMap((status) =>
      status === "starting" ? Effect.fail("starting" as const) : Effect.succeed(status),
    ),
    Effect.retry(Schedule.spaced("250 millis")),
    Effect.timeoutOrElse({ duration: REOPEN_WITHIN, orElse: () => Effect.succeed(undefined) }),
    Effect.map((status) => status !== undefined && OPEN.has(status)),
    Effect.orElseSucceed(() => false),
  );
};
