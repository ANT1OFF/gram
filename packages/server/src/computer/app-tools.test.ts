import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AppToolRegistry, type AppToolRegistryShape } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ComputerAppToolsLive } from "./app-tools.ts";
import { ScreenDriverChoice } from "./screens.ts";

const registeredOn = (unavailable: string | undefined) =>
  Effect.gen(function* () {
    const names: string[] = [];
    const registry = Layer.succeed(AppToolRegistry, {
      register: (definitions) =>
        Effect.sync(() => {
          for (const definition of definitions) names.push(definition.descriptor.name);
        }),
    } as Partial<AppToolRegistryShape> as AppToolRegistryShape);
    const driver = Layer.succeed(ScreenDriverChoice, {
      unavailable: () => unavailable,
      start: () => Promise.reject(new Error("no private screen in tests")),
      reap: () => Promise.resolve(),
    });
    yield* Layer.build(
      ComputerAppToolsLive.pipe(
        Layer.provide(registry),
        Layer.provide(driver),
        Layer.provide(Layer.succeed(ThreadStore, {} as never)),
        Layer.provide(Layer.succeed(ThreadRuntimes, {} as never)),
      ),
    );
    return names;
  }).pipe(Effect.scoped);

describe("the computer tool", () => {
  it.effect("is given to sessions only on a machine that can run a private screen", () =>
    Effect.gen(function* () {
      expect(yield* registeredOn(undefined)).toEqual(["computer"]);
      expect(yield* registeredOn("A private screen runs only on Linux so far.")).toEqual([]);
    }),
  );
});
