// merge_when_ready claims "merged" only once GitHub shows the PR merged.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { hasGit } from "../git/test-repo.ts";
import { makeWorld, withServer } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { soloPr } from "./pr-tools-solo-kit.ts";

describe("merge_when_ready after gh took the merge", () => {
  it.effect.skipIf(!hasGit)(
    "a merge gh took but GitHub doesn't show merged is never told as merged",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        world.mergeQueued = true;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const pr = yield* soloPr(world, false);
            const base = pr.moveBase("base.txt");
            yield* pr.publish(base);
            yield* pr.tool("merge_when_ready").run({});
            yield* pr.publish(base, pr.head, "passing");
            yield* pr.merged;
            yield* pr.told("doesn't show it merged yet");
            const fake = yield* FakeAgentControl;
            const agent = fake.sessions.findLast((s) => s.options.threadId === pr.threadId);
            const queued = (yield* (yield* ThreadStore).listQueue(pr.threadId)).map((i) => i.input);
            expect(
              [...(agent?.sent ?? []), ...(agent?.steered ?? []), ...queued].some((input) =>
                input.text.includes("Gram merged"),
              ),
            ).toBe(false);
            expect(pr.merges()).toHaveLength(1);
          }),
        );
      }).pipe(Effect.scoped),
  );
});
