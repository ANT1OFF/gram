import { AgentUnavailable, type HostUnavailable } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { HOST_NOT_ANSWERING, type HostConnection } from "./protocol.ts";

/**
 * How long a session start that failed on the link to its machine waits for the machine to dial in
 * again before it gives up. A hosted platform's rollout takes a machine's link down for a few
 * seconds to about 3 minutes (research/hosted-link-drops-2026-12-04.md in the workspace's shared
 * folder).
 */
export const REDIAL_WAIT_MS = 3 * 60_000;

/** The words a host's open fails with when it can't reach Gram's app tools (`sessionsOnHost`). */
export const APP_TOOLS_UNREACHABLE = "Gram's app tools couldn't be reached";

/**
 * The start failed on the way between Gram and its machine, before any turn ran: the host didn't
 * answer the open, or answered that it couldn't reach Gram's app tools. A refusal of the machine's
 * own (a sign-in, a missing folder, a CLI that won't start) is not one: a retry would meet it again.
 */
export const failedOnTheLink = (error: AgentUnavailable): boolean =>
  error.message.includes(HOST_NOT_ANSWERING) || error.message.includes(APP_TOOLS_UNREACHABLE);

/** What a joined machine's start retry needs. */
export interface StartRetry {
  /** The machine's connection now, failing while it is offline (`Machine.connection`). */
  readonly dialed: Effect.Effect<HostConnection, HostUnavailable>;
  readonly waitMs?: number;
  readonly lookEvery?: Duration.Input;
}

const redialed = (
  retry: StartRetry,
  before: Option.Option<HostConnection>,
): Effect.Effect<boolean> =>
  retry.dialed.pipe(
    Effect.filterOrFail(
      (now) => !now.gone() && (Option.isNone(before) || now !== before.value),
      () => "not yet",
    ),
    Effect.retry(
      Schedule.spaced(retry.lookEvery ?? "1 second").pipe(
        Schedule.upTo({ duration: Duration.millis(retry.waitMs ?? REDIAL_WAIT_MS) }),
      ),
    ),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const said = (error: AgentUnavailable, more: string): AgentUnavailable =>
  new AgentUnavailable({
    agent: error.agent,
    ...(error.reason === undefined ? {} : { reason: error.reason }),
    message: `${error.message.trim()} ${more}`,
  });

/**
 * Opens a session on a joined machine, and when the open fails on the link to it
 * (`failedOnTheLink`), waits for the machine to dial in again and tries once more. Nothing ran in
 * the session yet, so the second open repeats nothing; the host ends what the first may have left
 * open for the thread. `onWait` says the start is waiting. If the machine doesn't dial in again
 * within `waitMs`, or the second open fails too, the start fails with a sentence that says so.
 */
export const openAfterRedial = <A, R>(
  open: Effect.Effect<A, AgentUnavailable, R>,
  retry: StartRetry | undefined,
  machine: string,
  onWait: Effect.Effect<void> = Effect.void,
): Effect.Effect<A, AgentUnavailable, R> =>
  retry === undefined
    ? open
    : Effect.gen(function* () {
        const before = yield* Effect.option(retry.dialed);
        return yield* open.pipe(
          Effect.catch((error) =>
            !failedOnTheLink(error)
              ? Effect.fail(error)
              : Effect.gen(function* () {
                  yield* onWait;
                  yield* Effect.logInfo(
                    "machines: a session start waits for its machine to dial in again",
                  ).pipe(Effect.annotateLogs({ machine, agent: error.agent }));
                  if (!(yield* redialed(retry, before))) {
                    const minutes = Math.round((retry.waitMs ?? REDIAL_WAIT_MS) / 60_000);
                    return yield* Effect.fail(
                      said(
                        error,
                        `Gram waited ${minutes} min for ${machine} to reconnect, and it didn't.`,
                      ),
                    );
                  }
                  return yield* open.pipe(
                    Effect.mapError((again) =>
                      failedOnTheLink(again)
                        ? said(again, `It failed again after ${machine} reconnected.`)
                        : again,
                    ),
                  );
                }),
          ),
        );
      });
