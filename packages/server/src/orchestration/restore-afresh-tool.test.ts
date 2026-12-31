import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { hasGit } from "../git/test-repo.ts";
import { inServer } from "./service-kit.ts";
import { openOrchestrator, spawn } from "./test-harness.ts";

describe.skipIf(!hasGit)("restore_worktree", () => {
  it.effect("asks the user before its own worker starts again without its earlier work", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session, thread } = yield* openOrchestrator(world);
        const { thread: worker } = yield* spawn(session, { feature: "x" });
        const registry = yield* AppToolRegistry;
        const tool = registry
          .forThread(thread.id, "orchestrator")
          .find(({ descriptor }) => descriptor.name === "restore_worktree")!;
        const threadId = worker.id;
        expect(yield* tool.needsApproval!({ threadId })).toBe(false);
        expect(yield* tool.needsApproval!({ threadId, fromPr: true })).toBe(false);
        const afresh = { threadId, afresh: true };
        expect(yield* tool.needsApproval!(afresh)).toBe(true);
        expect(yield* tool.describe!(afresh)).toContain("without the earlier work");
      }),
    ),
  );
});
