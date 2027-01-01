import type { AppTool } from "@gram/agents";
import { AppToolError } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import type * as Scope from "effect/Scope";

/**
 * How long a Codex session's call may run while it asks nobody. It is Codex's own default for an
 * MCP call, which Gram's server is configured out of (`appToolsServer`): Codex counts the
 * time a person takes to answer a card, and its `thread/increment_elicitation` doesn't stop that
 * clock for an MCP call (measured on codex 0.180.0).
 */
export const CodexCallLimit = Context.Reference<number>("@gram/server/CodexCallLimit", {
  defaultValue: () => 300_000,
});

interface CallClock {
  asking: number;
  countedFrom: number;
  readonly nobodyAsked: Latch.Latch;
}

const RunningCall = Context.Reference<CallClock | undefined>("@gram/server/RunningCall", {
  defaultValue: () => undefined,
});

/** Runs `wait`, a wait for a person's answer, off the clock of the tool call it is part of. */
export const whileAsking = <A, E, R>(wait: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const clock = yield* RunningCall;
    if (clock === undefined) return yield* wait;
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        clock.asking++;
        clock.nobodyAsked.closeUnsafe();
      }),
      () => wait,
      () =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          clock.asking--;
          clock.countedFrom = now;
          if (clock.asking === 0) clock.nobodyAsked.openUnsafe();
        }),
    );
  });

const ranOut = (clock: CallClock, limitMs: number) =>
  Effect.gen(function* () {
    while (true) {
      yield* clock.nobodyAsked.await;
      const left = clock.countedFrom + limitMs - (yield* Clock.currentTimeMillis);
      if (left > 0) yield* Effect.sleep(left);
      else if (clock.asking === 0) return;
    }
  });

/**
 * `tool` with each call ended once it has run `limitMs` without asking anybody. The time a card
 * waits doesn't count, and an answer starts the limit again. The caller hears at once, even where
 * the work can't be interrupted: that goes on in `scope`.
 */
export const endedWhenHung = (tool: AppTool, limitMs: number, scope: Scope.Scope): AppTool => ({
  ...tool,
  run: (raw) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const clock: CallClock = {
          asking: 0,
          countedFrom: yield* Clock.currentTimeMillis,
          nobodyAsked: Latch.makeUnsafe(true),
        };
        const call = yield* tool
          .run(raw)
          .pipe(Effect.provideService(RunningCall, clock), Effect.forkIn(scope));
        const hung = ranOut(clock, limitMs).pipe(
          Effect.andThen(Effect.forkIn(Fiber.interrupt(call), scope)),
          Effect.andThen(
            Effect.fail(
              new AppToolError({
                tool: tool.descriptor.name,
                message: `Gram ended ${tool.descriptor.name}: it ran for ${Math.round(limitMs / 1000)} seconds without an answer. It may have done part of its work, so check before you call it again.`,
              }),
            ),
          ),
        );
        return yield* restore(Effect.raceFirst(Fiber.join(call), hung)).pipe(
          Effect.onInterrupt(() => Fiber.interrupt(call)),
        );
      }),
    ),
});
