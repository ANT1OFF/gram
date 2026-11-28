// A worker's reports read back whole: what a digest's excerpt points to, however many it filed.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { hasGit } from "../git/test-repo.ts";
import { inServer } from "./service-kit.ts";
import { openOrchestrator, spawn } from "./test-harness.ts";

interface Read {
  readonly total: number;
  readonly reports: ReadonlyArray<{ readonly state: string; readonly summary: string }>;
}

describe.skipIf(!hasGit)("reading a worker's reports", () => {
  it.effect("gives every part of a long report in one call, newest first", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const judge = yield* spawn(session, { feature: "judge", title: "Judge" });
        for (let part = 1; part <= 16; part += 1) {
          yield* judge.session.callTool("report", {
            state: part === 16 ? "done" : "progress",
            summary: `Part ${part}: ${"score evidence ".repeat(60)}`,
          });
        }
        const read = (yield* session.callTool("list_workers", {
          reports: { threadId: judge.thread.id, limit: 20 },
        })) as Read;
        expect(read.total).toBe(16);
        expect(read.reports.map((each) => each.summary.split(":")[0])).toEqual(
          Array.from({ length: 16 }, (_, index) => `Part ${16 - index}`),
        );
        expect(read.reports[0]!.summary.length).toBeGreaterThan(800);
        const latest = (yield* session.callTool("list_workers", {
          reports: { threadId: judge.thread.id },
        })) as Read;
        expect(latest.reports).toHaveLength(5);
      }),
    ),
  );

  it.effect("refuses a thread that isn't a worker of the workspace", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const refused = yield* session
          .callTool("list_workers", { reports: { threadId: "not-a-thread" } })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({ message: expect.stringContaining("not_your_worker") });
      }),
    ),
  );
});
