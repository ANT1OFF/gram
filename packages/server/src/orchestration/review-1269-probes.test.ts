// Reviewer probes for #1269 (local only, never committed).
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as nodePath from "node:path";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { hasGit, run } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { Orchestration } from "./service.ts";
import { inServer } from "./service-kit.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  serverLayer,
  settle,
  spawn,
  waitSent,
  type World,
} from "./test-harness.ts";

const CLAUDE = { agent: "claude", model: "fake-opus", default: true } as const;
const ANTIGRAVITY = { agent: "antigravity", model: "fake-opus" } as const;
const GROK = { agent: "grok", model: "fake-opus" } as const;

const opensOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return fake.sessions.filter((s) => s.options.threadId === threadId);
  });

const hookLayer = (on: () => boolean) =>
  Layer.succeed(DecisionHook)({
    enabled: Effect.sync(on),
    decide: () => Effect.succeed({ id: "", decision: "allow" }),
  });

const plainOn = (world: World, branch: string, agent: "antigravity" | "grok") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const path = nodePath.join(world.dir, `wt-${branch.replaceAll("/", "-")}`);
    run(world.repo, "worktree", "add", "-b", branch, path);
    const thread = yield* runtimes.create({
      projectRoot: world.repo,
      checkout: { kind: "worktree", path, branch, repoRoot: world.repo },
      title: "Plain",
      model: { agent, model: "fake-opus" },
      input: { text: "hello" },
    } as never);
    const session = yield* waitSent(thread.id, 1);
    yield* completeTurn(session);
    return yield* store.getThread(thread.id);
  });

describe.skipIf(!hasGit)("review #1269 probes", () => {
  it.effect("adoption of a plain Antigravity thread into a Publish workspace is refused", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const orchestration = yield* Orchestration;
        const { workspaceId } = yield* openOrchestrator(world);
        const plain = yield* plainOn(world, "fix/agy-adopt", "antigravity");
        expect(plain.model.agent).toBe("antigravity");
        const refused = yield* Effect.flip(
          orchestration.joinWorkspace(plain.id, workspaceId as WorkspaceId, {}),
        );
        expect(refused.message).toMatch(/cannot enforce|asks before/);
        yield* settle;
        const gated = (yield* opensOf(plain.id)).filter((s) => s.options.outwardGate !== undefined);
        expect(gated).toEqual([]);
      }),
    ),
  );

  it.effect("adoption at Full under the hook never opens a worker session on Antigravity", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      let on = false;
      yield* Effect.gen(function* () {
        const orchestration = yield* Orchestration;
        const { thread, workspaceId } = yield* openOrchestrator(world);
        yield* atAutonomy(thread, "full", { workerModels: [CLAUDE, ANTIGRAVITY] });
        const plain = yield* plainOn(world, "fix/agy-hook", "antigravity");
        on = true;
        const joined = yield* Effect.exit(
          orchestration.joinWorkspace(plain.id, workspaceId as WorkspaceId, {}),
        );
        yield* settle;
        yield* settle;
        const opens = yield* opensOf(plain.id);
        // Whatever the join answered, no worker-audience session opened on Antigravity.
        expect(
          opens.filter((s) => s.options.audience === "worker" || s.options.outwardGate !== undefined)
            .length,
        ).toBe(0);
        const runtimes = yield* ThreadRuntimes;
        const status1 = yield* runtimes.status(plain.id);
        const sent = yield* Effect.exit(runtimes.send(plain.id, { text: "From the orchestrator." }));
        yield* settle;
        const after = yield* opensOf(plain.id);
        expect(joined._tag).toBe("Success");
        expect(status1).toBe("error");
        expect(opens.every((o) => o.closed)).toBe(true);
        expect(sent._tag).toBe("Failure");
        expect(after.filter((o) => o.options.audience === "worker")).toEqual([]);
        expect(after.flatMap((o) => o.sent.map((x) => x.text))).not.toContain("From the orchestrator.");
      }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hookLayer(() => on)))));
    }),
  );

  it.effect("a named other worker model on Antigravity under the hook at Full starts no Antigravity worker", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* Effect.gen(function* () {
        const orchestration = yield* Orchestration;
        const store = yield* ThreadStore;
        const { thread } = yield* openOrchestrator(world);
        yield* atAutonomy(thread, "full", { workerModels: [CLAUDE], otherWorkerModels: true });
        const spawned = yield* Effect.exit(
          orchestration.spawnWorker(thread.id, {
            project: "shop",
            feature: "other-agy",
            title: "Other",
            brief: "Do it.",
            model: "antigravity:fake-opus",
          }),
        );
        expect(JSON.stringify(spawned)).toMatch(/host policy asks before actions leave the machine/);
        yield* settle;
        const threads = yield* store.listThreads;
        const agyWorkers = threads.filter(
          (t) => t.spawnedBy !== undefined && t.model.agent === "antigravity",
        );
        expect(agyWorkers).toEqual([]);
      }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hookLayer(() => true)))));
    }),
  );

  it.effect("a named other worker model on Antigravity at Publish starts no Antigravity worker", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const orchestration = yield* Orchestration;
        const store = yield* ThreadStore;
        const { thread } = yield* openOrchestrator(world);
        yield* store.updateWorkspace(thread.workspaceId as WorkspaceId, (state) => ({
          ...state,
          charter: { ...state.charter, autonomy: "publish", workerModels: [CLAUDE], otherWorkerModels: true },
        }));
        const spawned = yield* Effect.exit(
          orchestration.spawnWorker(thread.id, {
            project: "shop",
            feature: "other-agy-pub",
            title: "Other",
            brief: "Do it.",
            model: "antigravity:fake-opus",
          }),
        );
        expect(JSON.stringify(spawned)).toMatch(/needs Full autonomy/);
        yield* settle;
        const threads = yield* store.listThreads;
        expect(
          threads.filter((t) => t.spawnedBy !== undefined && t.model.agent === "antigravity"),
        ).toEqual([]);
      }),
    ),
  );

  it.effect("Grok Build stays out by default: spawn falls back, adoption refused at Full", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const orchestration = yield* Orchestration;
        const store = yield* ThreadStore;
        const { thread, workspaceId } = yield* openOrchestrator(world);
        const session = yield* atAutonomy(thread, "full", { workerModels: [CLAUDE, GROK] });
        const worker = yield* spawn(session, { feature: "grok-fallback", model: "grok:fake-opus" });
        expect(worker.thread.model.agent).toBe("claude");
        expect(worker.result.warning).toMatch(/unavailable here/);
        const plain = yield* plainOn(world, "fix/grok-adopt", "grok");
        const refused = yield* Effect.flip(
          orchestration.joinWorkspace(plain.id, workspaceId as WorkspaceId, {}),
        );
        expect(refused.message).toMatch(/isn't admitted as a worker/);
        const threads = yield* store.listThreads;
        expect(threads.filter((t) => t.spawnedBy !== undefined && t.model.agent === "grok")).toEqual(
          [],
        );
      }),
    ),
  );

  it.effect("a Claude worker under the hook at Full still spawns on Claude with the all gate", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* Effect.gen(function* () {
        const { thread } = yield* openOrchestrator(world);
        const session = yield* atAutonomy(thread, "full", { workerModels: [CLAUDE] });
        const worker = yield* spawn(session, { feature: "claude-hooked" });
        expect(worker.thread.model.agent).toBe("claude");
        expect(worker.result.warning).toBeUndefined();
        expect(worker.session.options.outwardGate).toBe("all");
      }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hookLayer(() => true)))));
    }),
  );

  it.effect("a message queued to a Full worker's turn survives the refused reopen after lowering", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const fake = yield* FakeAgentControl;
        const { thread } = yield* openOrchestrator(world);
        const session = yield* atAutonomy(thread, "full", { workerModels: [ANTIGRAVITY] });
        const worker = yield* spawn(session, { feature: "queued-survives" });
        yield* worker.session.callTool("report", { state: "progress", summary: "Started." });
        yield* completeTurn(worker.session);
        yield* runtimes.markCompleted(worker.thread.id, "user");
        yield* runtimes.send(worker.thread.id, { text: "One more thing." });
        yield* settle;
        yield* runtimes.send(worker.thread.id, { text: "QUEUED-AFTER" });
        expect((yield* store.listQueue(worker.thread.id)).map((i) => i.input.text)).toContain(
          "QUEUED-AFTER",
        );
        yield* atAutonomy(thread, "supervised");
        yield* settle;
        yield* settle;
        const delivered = fake.sessions
          .filter((s) => s.options.threadId === worker.thread.id)
          .flatMap((s) => s.sent.map((x) => x.text));
        expect(delivered.filter((t) => t.includes("QUEUED-AFTER"))).toEqual([]);
        expect((yield* store.listQueue(worker.thread.id)).map((i) => i.input.text)).toContain(
          "QUEUED-AFTER",
        );
      }),
    ),
  );
});
