// What a provider's packing policy lets a spawn ask for, and a dedicated machine's one worker. A
// fake app answers for a hosted server: no network, and no machine is ever started.

import { describe, expect, it } from "@effect/vitest";
import type { Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { failure, prepare, setup, worker } from "./worker-packing-harness.ts";

describe("a dedicated machine", () => {
  it.effect("is started as dedicated, and takes no second worker while its first is on it", () =>
    Effect.gen(function* () {
      const threads: Thread[] = [];
      const { spawn, startsOf } = yield* setup({ threads: () => threads });
      const planned = yield* spawn({ dedicated: true });
      expect(Exit.isSuccess((yield* prepare(planned!)).ready)).toBe(true);
      expect(startsOf()[0]?.body["sharing"]).toEqual({ mode: "dedicated" });
      expect(planned?.placement).toMatchObject({ packing: "dedicated" });
      threads.push(worker("d", `m-${planned!.name}`, planned!.placement));
      expect(failure(yield* Effect.exit(spawn({ shareWith: planned!.name })))).toMatch(
        /is for 1 worker and has 1/,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("is where a workspace that packs dedicated puts a spawn naming no place", () =>
    Effect.gen(function* () {
      const { spawn, startsOf } = yield* setup({ charter: { workerPacking: "dedicated" } });
      const planned = yield* spawn(undefined);
      expect(Exit.isSuccess((yield* prepare(planned!)).ready)).toBe(true);
      expect(startsOf()[0]?.body["sharing"]).toEqual({ mode: "dedicated" });
    }).pipe(Effect.scoped),
  );
});

describe("a provider's packing policy", () => {
  it.effect("refuses a pick it doesn't allow before any machine is asked for", () =>
    Effect.gen(function* () {
      for (const [modes, sandbox] of [
        [["dedicated"], { shared: true }],
        [["follow-use"], { dedicated: true }],
        [[], { shared: true }],
        [[], { dedicated: true }],
      ] as const) {
        const { spawn, startsOf, attachesOf } = yield* setup({ packing: { modes } });
        expect(failure(yield* Effect.exit(spawn(sandbox)))).toMatch(/packing_not_allowed: /);
        expect(startsOf()).toHaveLength(0);
        expect(attachesOf()).toHaveLength(0);
      }
      // A machine of its own, or one never shared, is always there to ask for.
      for (const sandbox of [{ own: true }, { own: true, exclusive: true }]) {
        const { spawn } = yield* setup({ packing: { modes: [] } });
        expect(failure(yield* Effect.exit(spawn(sandbox)))).toBe("placed");
      }
    }).pipe(Effect.scoped),
  );

  it.effect("caps a machine at its most workers, and at one where it allows no sharing", () =>
    Effect.gen(function* () {
      const capped = yield* setup({
        cap: 4,
        packing: { modes: ["follow-use"], workersPerMachine: 2 },
      });
      const burst = [
        yield* capped.spawn({ shared: true }),
        yield* capped.spawn({ shared: true }),
        yield* capped.spawn({ shared: true }),
      ];
      expect(new Set(burst.map((each) => each?.name)).size).toBe(2);
      // Dedicated machines only: a worker's own machine takes no second one.
      const threads: Thread[] = [];
      const alone = yield* setup({ threads: () => threads, packing: { modes: ["dedicated"] } });
      const own = yield* alone.spawn({ own: true });
      expect(Exit.isSuccess((yield* prepare(own!)).ready)).toBe(true);
      threads.push(worker("o", `m-${own!.name}`, own!.placement));
      expect(failure(yield* Effect.exit(alone.spawn({ shareWith: own!.name })))).toMatch(
        /is for 1 worker and has 1/,
      );
    }).pipe(Effect.scoped),
  );
});
