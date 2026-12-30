import type { RoutineClaim, RoutineRun, ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { RoutineRegistryShape } from "../embedding/routine-registry.ts";

export const PERMISSION_WAIT_MS = 10 * 60_000;
export const PERMISSION_RETRY_MS = 60_000;
export const ACCESS_LOST =
  "Whoever this routine runs for no longer has access to this workspace. Someone who has can open a new orchestrator and make the routine there.";
export const NO_ANSWER =
  "The host didn't answer whether this routine may run, so it was skipped. It runs again at its next time.";

interface Holder {
  readonly id: ThreadId;
  readonly person: string | undefined;
}

export class CheckStart extends Data.TaggedError("CheckStart")<{
  readonly holder: Holder;
  readonly requestId: string;
}> {}

interface Answer {
  readonly check: CheckStart;
  readonly allowed: boolean | undefined;
}

const Checked = Context.Reference<Answer | undefined>("@gram/server/RoutineStart", {
  defaultValue: () => undefined,
});

export const permissionFailure = (holder: Holder, claim: RoutineClaim, at: number) =>
  Effect.gen(function* () {
    if (claim.manual === true || holder.person === undefined) return undefined;
    const answer = yield* Checked;
    if (
      answer === undefined ||
      answer.check.requestId !== claim.requestId ||
      answer.check.holder.id !== holder.id ||
      answer.check.holder.person !== holder.person
    )
      return yield* new CheckStart({ holder, requestId: claim.requestId });
    if (answer.allowed) return undefined;
    return {
      at,
      outcome: "failed",
      detail: answer.allowed === false ? ACCESS_LOST : NO_ANSWER,
    } satisfies RoutineRun;
  });

export const checkingStart = <A, E>(
  registry: RoutineRegistryShape,
  locked: Effect.Effect<A, E | CheckStart>,
) =>
  Effect.gen(function* () {
    let answer: Answer | undefined;
    let deadline: number | undefined;
    while (true) {
      const attempt = yield* locked.pipe(
        Effect.provideService(Checked, answer),
        Effect.map((value) => ({ value })),
        Effect.catch((error) =>
          error instanceof CheckStart ? Effect.succeed({ check: error }) : Effect.fail(error),
        ),
      );
      if ("value" in attempt) return attempt.value;
      const { check } = attempt;
      const now = yield* Clock.currentTimeMillis;
      deadline ??= now + PERMISSION_WAIT_MS;
      const allowed =
        now >= deadline ? undefined : yield* registry.mayRun(check.holder.id, check.holder.person);
      const remaining = deadline - (yield* Clock.currentTimeMillis);
      if (allowed === undefined && remaining > 0) {
        yield* Effect.sleep(Math.min(PERMISSION_RETRY_MS, remaining));
        answer = undefined;
      } else {
        answer = { check, allowed: remaining > 0 ? allowed : undefined };
      }
    }
  });
