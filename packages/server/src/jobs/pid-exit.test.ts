/* oxlint-disable anti-slop/no-module-mocking -- simulate a host where the fixed interpreter is absent */
import type * as ChildProcess from "node:child_process";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scheduler from "effect/Scheduler";
import { vi } from "vitest";
import { processIdentity } from "./adoption.ts";
import { waitForPidLoss } from "./pid-exit.ts";

const listeners = vi.hoisted(() => Promise.withResolvers<number>());
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof ChildProcess>();
  return {
    ...real,
    spawn: () => {
      const child = real.spawn("/gram-no-such-interpreter");
      child.once("error", () => listeners.resolve(child.listenerCount("error")));
      return child;
    },
  };
});

it.live("handles a missing observer before the acquiring fiber can yield", () =>
  Effect.gen(function* () {
    const identity = yield* processIdentity(process.pid);
    expect(identity).toBeDefined();
    const fiber = yield* Effect.forkScoped(
      waitForPidLoss(process.pid, identity!).pipe(
        Effect.provideService(Scheduler.MaxOpsBeforeYield, 1),
      ),
    );
    expect(yield* Effect.promise(() => listeners.promise)).toBe(1);
    yield* Fiber.interrupt(fiber);
  }).pipe(Effect.scoped),
);
