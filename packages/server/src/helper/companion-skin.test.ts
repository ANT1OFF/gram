import { describe, expect, it } from "@effect/vitest";
import type { DescribedCompanionSkin, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { COMPANION_SKIN_SYSTEM, describeCompanionSkin } from "./companion-skin.ts";
import type { HelperJob, HelperResult, HelperScheduler } from "./scheduler.ts";

const T = "t-companion" as ThreadId;
const SKIN: DescribedCompanionSkin = {
  name: "Moss",
  params: { shape: "blob", eyes: "arc", mouth: "smile", accessory: "leaf", mark: "state" },
  colours: { body: "accent", ink: "on-accent" },
  motion: "calm",
};
function harness(result: HelperResult<DescribedCompanionSkin>) {
  const jobs: HelperJob<unknown, unknown>[] = [];
  const schedule: HelperScheduler["Service"]["schedule"] = <A, I>(job: HelperJob<A, I>) => {
    jobs.push(job);
    return Effect.succeed(result as HelperResult<A>);
  };
  return { jobs, schedule };
}
const failing: HelperScheduler["Service"]["schedule"] = () => Effect.die("boom");

describe("describe-it companion skins", () => {
  it.effect("schedules the fenced description through suggest with a stable basis", () =>
    Effect.gen(function* () {
      const { jobs, schedule } = harness({ _tag: "Done", cached: false, value: SKIN });
      expect(yield* describeCompanionSkin(schedule, T, "a mossy little blob")).toEqual(SKIN);
      const first = jobs[0]!;
      expect(first).toMatchObject({
        kind: "suggest",
        namespace: "companionSkin",
        threadId: T,
        lane: "interactive",
        promptVersion: 1,
        system: COMPANION_SKIN_SYSTEM,
      });
      expect(yield* first.prompt).toBe(
        '<material>{"description":"a mossy little blob"}</material>\nAvatar JSON:',
      );
      yield* describeCompanionSkin(schedule, T, "  a mossy little blob ");
      expect(jobs[1]!.basis).toBe(first.basis);
    }),
  );
  it.effect("asks nothing for empty or oversized descriptions", () =>
    Effect.gen(function* () {
      const { jobs, schedule } = harness({ _tag: "Done", cached: false, value: SKIN });
      expect(yield* describeCompanionSkin(schedule, T, "  ")).toBeUndefined();
      expect(yield* describeCompanionSkin(schedule, T, "x".repeat(401))).toBeUndefined();
      expect(jobs).toHaveLength(0);
    }),
  );
  it.effect("gives nothing when the helper is off or fails", () =>
    Effect.gen(function* () {
      const off = harness({ _tag: "Superseded" });
      expect(yield* describeCompanionSkin(off.schedule, T, "a calm square")).toBeUndefined();
      expect(yield* describeCompanionSkin(failing, T, "a calm square")).toBeUndefined();
    }),
  );
});
