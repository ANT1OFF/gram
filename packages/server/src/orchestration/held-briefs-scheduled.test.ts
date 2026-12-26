import { expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Timers } from "../embedding/timers.ts";
import { hasGit } from "../git/test-repo.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import type { HeldSpawn } from "./service.ts";
import { makeWorld, openOrchestrator, outboxOf, waitReal, withServer } from "./test-harness.ts";

const HOUR = 3_600_000;

it.effect.skipIf(!hasGit)(
  "tells the scheduler when a brief held for a usage limit is due",
  () => {
    const asked = new Map<string, number>();
    return Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          const readings = yield* UsageLimitReadings;
          yield* session.emit({
            type: "rateLimit",
            status: "rejected",
            window: "five_hour",
            resetsAt: (yield* Clock.currentTimeMillis) + HOUR,
          });
          yield* waitReal(
            "the refusal",
            Effect.map(readings.current, (all) => all.some((each) => each.status === "rejected")),
          );
          const held = (yield* session.callTool("spawn_worker", {
            project: "shop",
            feature: "later",
            title: "Build later",
            brief: "Do the later work.",
            priority: "low",
          })) as HeldSpawn | { readonly threadId: ThreadId };
          expect("held" in held && held.held).toBe(true);
          const [brief] = (yield* outboxOf(workspaceId)).heldBriefs ?? [];
          expect(brief).toBeDefined();
          expect(asked.get(`limit-reset:${workspaceId}`)).toBeGreaterThanOrEqual(brief!.until);
        }),
      );
    }).pipe(
      Effect.provideService(Timers, {
        until: (key, at) =>
          Effect.andThen(
            Effect.sync(() => void asked.set(key, at)),
            Effect.never,
          ),
        keepRegistered: Effect.void,
      }),
    );
  },
  { timeout: 90_000 },
);
