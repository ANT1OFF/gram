// The shared MCP servers and a workspace's threads: a thread out of its workspace's filter gets none.
import { describe, expect, it } from "@effect/vitest";
import type { SharedMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { sharedSeal } from "../connectors/shared-seal.ts";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { inServer, sessionsOf } from "./service-kit.ts";
import { atAutonomy, openOrchestrator, spawn, stopSilently, waitReal } from "./test-harness.ts";

const DOCS: SharedMcpServer = {
  name: "docs",
  server: { type: "http", url: "https://mcp.example.test/docs" },
};

describe.skipIf(!hasGit)("the shared MCP servers in a workspace", () => {
  it.effect(
    "go to a worker under its workspace's filter, and to no plain thread that still names the workspace",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          yield* store.updateSettings((settings) => ({
            ...settings,
            agents: { ...settings.agents, sharedMcpServers: [DOCS] },
          }));
          yield* sharedSeal().confirm([DOCS]);
          const { session, thread } = yield* openOrchestrator(world);
          yield* atAutonomy(thread, "full");
          const worker = yield* spawn(session, { feature: "mail-trigger" });
          expect(worker.session.options.sharedMcpServers?.map((each) => each.name)).toEqual([
            "docs",
          ]);
          yield* stopSilently(worker.session);
          yield* TestClock.adjust("30 seconds");

          // Its orchestrator closes: the worker reopens as a plain thread that keeps the workspace.
          yield* runtimes.close(thread.id);
          const reopened = yield* waitReal(
            "the worker's reloaded session",
            sessionsOf(worker.thread.id).pipe(Effect.map((sessions) => sessions[1])),
          );
          expect(reopened.options).toMatchObject({ audience: "plain" });
          expect((yield* store.getThread(worker.thread.id)).workspaceId).toBeDefined();
          expect(reopened.options.sharedMcpServers).toBeUndefined();
        }),
      ),
  );
});
