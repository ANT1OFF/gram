import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { makeStopMarks } from "./stop-marks.ts";
import { MACHINE, THREADS } from "./stop-resume-test-fixtures.ts";
import { prepareStop, type StopResumeDeps } from "./stop-resume.ts";

describe("a stop of a machine with a thread that waits for an answer", () => {
  it.effect("rests a thread that waits for an answer only where the stop asks for it", () =>
    Effect.gen(function* () {
      const asked: Array<boolean | undefined> = [];
      const deps = {
        hosts: {
          connection: () =>
            Effect.succeed({
              hello: { capabilities: [], features: [] },
              stop: {
                cancel: Effect.void,
                prepare: () =>
                  Effect.succeed({
                    idle: false,
                    busy: { turns: 1, terminals: 0, clones: 0, checks: 0 },
                    kept: [],
                  }),
              },
            }),
          stops: makeStopMarks(),
        },
        store: { listThreads: Effect.succeed(THREADS) },
        runtimes: {
          restSession: (_id: ThreadId, options?: { readonly keepingCards?: boolean }) =>
            Effect.sync(() => {
              asked.push(options?.keepingCards);
              return "rested";
            }),
        },
      } as unknown as StopResumeDeps;
      yield* prepareStop(deps, MACHINE, { force: true });
      expect(new Set(asked)).toEqual(new Set([undefined]));
      asked.length = 0;
      yield* prepareStop(deps, MACHINE, { force: true, keepCards: true });
      expect(new Set(asked)).toEqual(new Set([true]));
    }),
  );
});
