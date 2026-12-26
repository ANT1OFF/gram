import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { TestClock } from "effect/testing";
import { PathProbe, Proc } from "./proc.ts";
import { Tools, ToolsLive } from "./tools.ts";

/** `ToolsLive` over a `gh` that takes a second to say it is signed in, counting how often it is asked. */
const slowGh = () => {
  const asked = { times: 0 };
  const tools = ToolsLive.pipe(
    Layer.provide(
      Layer.succeed(Proc)({
        run: () =>
          Effect.gen(function* () {
            asked.times += 1;
            yield* Effect.sleep("1 second");
            return { status: 0, stdout: "", stderr: "", truncated: false };
          }),
      }),
    ),
    Layer.provide(Layer.succeed(PathProbe)({ path: Effect.succeed("") })),
  );
  return { asked, tools };
};

describe("whether gh is signed in", () => {
  it.effect("is checked once for everyone who asks while the check runs", () => {
    const { asked, tools } = slowGh();
    return Effect.gen(function* () {
      const { ghReady } = yield* Tools;
      const everyone = yield* Effect.forkScoped(
        Effect.all(
          Array.from({ length: 50 }, () => ghReady),
          { concurrency: "unbounded" },
        ),
      );
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(everyone)).toEqual(Array.from({ length: 50 }, () => true));
      expect(asked.times).toBe(1);
    }).pipe(Effect.provide(tools));
  });

  it.effect("is checked again for the next one when whoever was asking gives up", () => {
    const { asked, tools } = slowGh();
    return Effect.gen(function* () {
      const { ghReady } = yield* Tools;
      const first = yield* Effect.forkScoped(ghReady);
      yield* TestClock.adjust("500 millis");
      const second = yield* Effect.forkScoped(ghReady);
      yield* Fiber.interrupt(first);
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(second)).toBe(true);
      expect(asked.times).toBe(2);
    }).pipe(Effect.provide(tools));
  });
});
