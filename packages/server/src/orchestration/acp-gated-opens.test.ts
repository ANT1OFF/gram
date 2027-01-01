// A Grok Build orchestrator or worker never runs under an outward gate, at whichever point its
// session opens: revival, a lowered charter, the decision hook, a model switch.
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_CHARTER, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { hasGit } from "../git/test-repo.ts";
import { threadHandlers } from "../rpc/handlers/threads.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { orchestrationHandlers } from "./handler.ts";
import { Orchestration } from "./service.ts";
import { inServer } from "./service-kit.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  openProject,
  outboxOf,
  serverLayer,
  settle,
  spawn,
  stopSilently,
  waitReal,
  waitSent,
  waitStatus,
} from "./test-harness.ts";

const GROK = { agent: "grok", model: "fake-opus" } as const;
const FULL_ONLY = /Grok Build runs as a worker only with pushes and merges set to Allow/;

/** The sessions opened for `threadId` under any outward gate. */
const gatedOpens = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return fake.sessions.filter(
      (session) =>
        session.options.threadId === threadId && session.options.outwardGate !== undefined,
    );
  });

/** Waits for the thread to be in error, with `why` in its summary. */
const refusedWith = (threadId: ThreadId, why: RegExp) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const summary = yield* waitReal(
      "the refused open",
      Effect.map(runtimes.summaryOf(threadId), (each) =>
        each?.status === "error" ? each : undefined,
      ),
    );
    expect(JSON.stringify(summary)).toMatch(why);
    return summary;
  });

/** A Full workspace whose orchestrator spawned a Grok Build worker, idle after its brief. */
const fullWorker = (world: Parameters<typeof openOrchestrator>[0]) =>
  Effect.gen(function* () {
    const { thread } = yield* openOrchestrator(world);
    const session = yield* atAutonomy(thread, "full", { workerModels: [GROK] });
    const worker = yield* spawn(session, { feature: "gated-open" });
    expect(worker.session.options).toMatchObject({ audience: "worker", model: GROK });
    expect(worker.session.options.outwardGate).toBeUndefined();
    yield* worker.session.callTool("report", { state: "progress", summary: "Started." });
    yield* completeTurn(worker.session);
    yield* waitStatus(worker.thread.id, "idle");
    return { thread, worker };
  });

describe.skipIf(!hasGit).each([["Grok Build", GROK]] as const)(
  "%s orchestrators under the outward gate",
  (name, model) => {
    for (const autonomy of ["publish", "supervised", "full"] as const) {
      it.effect(
        `rejects persisted ${name} picks at ${autonomy}${autonomy === "full" ? " with host policy" : ""} without changing a holderless workspace`,
        () =>
          Effect.gen(function* () {
            const world = yield* makeWorld;
            const hook = Layer.succeed(DecisionHook)({
              enabled: Effect.succeed(autonomy === "full"),
              decide: () => Effect.succeed({ id: "", decision: "allow" }),
            });
            yield* Effect.gen(function* () {
              const store = yield* ThreadStore;
              const service = yield* Orchestration;
              const handlers = yield* orchestrationHandlers;
              const project = yield* openProject(world);
              const base = {
                name: "Shop",
                projectIds: [project.id],
                homeProjectId: project.id,
              } as const;
              const charter = { ...DEFAULT_CHARTER, autonomy, orchestratorModel: model };
              const why = autonomy === "full" ? /host's policy/ : /pushes and merges set to Allow/;
              expect(
                (yield* Effect.flip(service.saveWorkspace({ ...base, charter }))).message,
              ).toMatch(why);
              if (autonomy !== "full") {
                expect(
                  (yield* Effect.flip(
                    service.openFromProfile({
                      workspaceId: WorkspaceId.make("profile"),
                      name: base.name,
                      projectRoot: project.root,
                      charter,
                      model,
                      create: () => Effect.die("A refused profile must never create a thread"),
                    }),
                  )).message,
                ).toMatch(why);
              }
              expect(yield* store.listWorkspaces).toEqual([]);
              const state = yield* service.saveWorkspace({
                ...base,
                charter: { ...DEFAULT_CHARTER, autonomy },
              });
              const workspaceId = state.workspace.id;
              const target = { workspaceId };
              const audit = {
                at: 1,
                threadId: ThreadId.make("tester"),
                proposerRole: "plain",
                scope: "workspace",
                workspaceId,
                approvedBy: "user",
                approvedAt: 1,
                changes: [],
                shown: [],
              } as const;
              const home = { projectId: project.id };
              expect(
                (yield* Effect.flip(service.setCharter(workspaceId, charter))).message,
              ).toMatch(why);
              expect(
                (yield* Effect.flip(
                  service.commitWorkspace({
                    expected: state,
                    name: base.name,
                    home,
                    projects: [home],
                    charter,
                    grant: () => Effect.void,
                    audit: () => audit,
                  }),
                )).message,
              ).toMatch(why);
              expect(
                (yield* Effect.flip(
                  service.changeCharter(
                    workspaceId,
                    [
                      {
                        key: "workspace.orchestratorModel",
                        path: ["orchestratorModel"],
                        before: state.charter.orchestratorModel,
                        after: model,
                      },
                    ],
                    audit,
                  ),
                )).message,
              ).toMatch(why);
              expect(
                (yield* Effect.flip(
                  handlers["workspace.startTask"]({
                    target,
                    orchestrator: model,
                    input: { text: "test" },
                  }),
                )).message,
              ).toMatch(why);
              expect(yield* store.getWorkspace(workspaceId)).toEqual(state);
              expect(yield* store.listThreads).toEqual([]);
              expect((yield* service.open(target)).model.agent).toBe("claude");
            }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hook))));
          }),
      );
    }

    it.effect(
      `rejects a stale task selection without saving its ${name} pick, then saves a successful pick`,
      () =>
        inServer((world) =>
          Effect.gen(function* () {
            const project = yield* openProject(world);
            const service = yield* Orchestration;
            const store = yield* ThreadStore;
            const handlers = yield* orchestrationHandlers;
            const state = yield* service.saveWorkspace({
              name: "Shop",
              homeProjectId: project.id,
              projectIds: [project.id],
              charter: { ...DEFAULT_CHARTER, autonomy: "full" },
            });
            const target = { workspaceId: state.workspace.id };
            const task = { target, orchestrator: model, input: { text: "test" } };
            const selection = yield* service.taskPreflight({ target });
            expect(
              (yield* Effect.flip(handlers["workspace.startTask"]({ ...task, selection }))).message,
            ).toContain("selected harness changed");
            expect(yield* store.getWorkspace(target.workspaceId)).toEqual(state);
            const started = yield* handlers["workspace.startTask"](task);
            expect(started.model.agent).toBe(model.agent);
            const saved = yield* store.getWorkspace(target.workspaceId);
            expect(saved.charter.orchestratorModel).toEqual(model);
            yield* (yield* ThreadRuntimes).close(started.id);
            for (const level of ["publish", "supervised"] as const) {
              expect(
                (yield* Effect.flip(
                  service.setCharter(target.workspaceId, { ...saved.charter, autonomy: level }),
                )).message,
              ).toContain("pushes and merges set to Allow");
            }
          }),
        ),
    );

    it.effect(`abandons a ${name} handoff when host policy turns on during checkpoint`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        let on = false;
        const hook = Layer.succeed(DecisionHook)({
          enabled: Effect.sync(() => on),
          decide: () => Effect.succeed({ id: "", decision: "allow" }),
        });
        yield* Effect.gen(function* () {
          const service = yield* Orchestration;
          const store = yield* ThreadStore;
          const { thread, workspaceId } = yield* openOrchestrator(world);
          const session = yield* atAutonomy(thread, "full");
          const before = yield* store.getWorkspace(workspaceId);
          yield* service.handoff(workspaceId, "user", model, { fresh: true });
          yield* waitSent(thread.id, 1);
          on = true;
          yield* session.completeTurn();
          yield* waitReal(
            "handoff abandoned",
            Effect.map(outboxOf(workspaceId), (out) => out.handoff === undefined),
          );
          expect((yield* store.getThread(thread.id)).model).toEqual(thread.model);
          expect((yield* store.getWorkspace(workspaceId)).charter).toEqual(before.charter);
          expect(
            (yield* FakeAgentControl).sessions.some((s) => s.options.model?.agent === model.agent),
          ).toBe(false);
        }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hook))));
      }),
    );

    for (const autonomy of ["publish", "supervised"] as const) {
      it.effect(`refuses a ${name} orchestrator at ${autonomy} and refuses lowering to it`, () =>
        inServer((world) =>
          Effect.gen(function* () {
            const orchestration = yield* Orchestration;
            const { thread, workspaceId } = yield* openOrchestrator(world);
            if (autonomy === "supervised") yield* atAutonomy(thread, autonomy);
            const preview = orchestration.taskPreflight({
              target: { workspaceId },
              orchestrator: model,
            });
            expect((yield* Effect.flip(preview)).message).toContain(
              "pushes and merges set to Allow",
            );
            const move = orchestration.handoff(workspaceId, "user", model, {
              fresh: true,
              checkpoint: false,
            });
            expect((yield* Effect.flip(move)).message).toMatch(
              /pushes and merges set to Allow.*outward approval gate/,
            );
            yield* atAutonomy(thread, "full", {
              workerModels: [{ agent: "claude", model: "fake-opus", default: true }],
            });
            expect((yield* preview).orchestrator).toEqual(model);
            if (autonomy === "publish") {
              yield* orchestration.handoff(workspaceId, "user", model, { fresh: true });
              expect((yield* Effect.flip(atAutonomy(thread, autonomy))).message).toContain(
                `Wait for the ${name} handoff`,
              );
              const checkpoint = yield* waitSent(thread.id, 1);
              yield* checkpoint.completeTurn();
            } else yield* move;
            const fake = yield* FakeAgentControl;
            const session = yield* waitReal(
              `${name} boot`,
              Effect.sync(() =>
                fake.sessions.find(
                  (s) =>
                    s.options.threadId === thread.id &&
                    s.options.model?.agent === model.agent &&
                    s.sent.length > 0,
                ),
              ),
            );
            expect(session.options.audience).toBe("orchestrator");
            expect(session.options.outwardGate).toBeUndefined();
            expect(
              yield* session.callTool("ask_user", { question: "Which release?" }),
            ).toMatchObject({ id: "Q1" });
            expect(yield* session.callTool("memory_read", { path: "questions.md" })).toMatchObject({
              content: expect.stringContaining("Which release?"),
            });
            expect(
              yield* session.callTool("close_question", {
                id: "Q1",
                answer: "Next release",
                how: "decided",
              }),
            ).toMatchObject({ closed: true });
            const worker = yield* spawn(session, { feature: "release-check" });
            expect(worker.thread.spawnedBy?.threadId).toBe(thread.id);
            expect(worker.session.options).toMatchObject({
              audience: "worker",
              model: { agent: "claude", model: "fake-opus" },
            });
            expect(worker.session.sent[0]?.text).toContain("Do the release-check work.");
            yield* completeTurn(session);
            expect((yield* Effect.flip(atAutonomy(thread, autonomy))).message).toContain(
              "Switch the orchestrator",
            );
          }),
        ),
      );
    }
  },
);

describe.skipIf(!hasGit)("Grok Build workers under the outward gate", () => {
  it.effect("won't lower autonomy while a Full Grok Build worker rests", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { thread, worker } = yield* fullWorker(world);
        expect(yield* runtimes.restSession(worker.thread.id)).toBe("rested");
        const refused = yield* Effect.flip(atAutonomy(thread, "supervised"));
        expect(refused.message).toMatch(/can't enforce its approval policy/);
      }),
    ),
  );

  it.effect(
    "keeps an archived Full worker from opening under the gate after autonomy is lowered",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const { thread, worker } = yield* fullWorker(world);
          expect(yield* runtimes.restSession(worker.thread.id)).toBe("rested");
          yield* runtimes.updateThread(worker.thread.id, (t) => ({ ...t, parked: true }));
          yield* atAutonomy(thread, "supervised");
          yield* runtimes.updateThread(worker.thread.id, (t) => ({ ...t, parked: false }));
          const refused = yield* Effect.flip(
            runtimes.send(worker.thread.id, { text: "Carry on." }),
          );
          expect(refused.message).toMatch(FULL_ONLY);
          expect(yield* gatedOpens(worker.thread.id)).toEqual([]);
          expect(yield* runtimes.status(worker.thread.id)).toBe("cold");
        }),
      ),
  );

  it.effect("cuts off a completed worker's Full turn when autonomy is lowered", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { thread, worker } = yield* fullWorker(world);
        yield* runtimes.markCompleted(worker.thread.id, "user");
        yield* runtimes.send(worker.thread.id, { text: "One more thing." });
        yield* waitStatus(worker.thread.id, "running");

        yield* atAutonomy(thread, "supervised");
        yield* waitReal(
          "the interrupt",
          Effect.sync(() => worker.session.interrupts > 0),
        );
        yield* refusedWith(worker.thread.id, FULL_ONLY);
        expect(yield* gatedOpens(worker.thread.id)).toEqual([]);
      }),
    ),
  );

  it.effect("never admits a completed worker's session opening as autonomy is lowered", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const runtimes = yield* ThreadRuntimes;
        const orchestration = yield* Orchestration;
        const { thread, worker } = yield* fullWorker(world);
        yield* runtimes.markCompleted(worker.thread.id, "user");
        expect(yield* runtimes.restSession(worker.thread.id)).toBe("rested");
        // The fake's open waits on the test clock: the charter is lowered past the open's check.
        yield* fake.setOpenDelay("1 second");
        const opens = fake.sessions.length;
        yield* Effect.forkScoped(runtimes.startSession(worker.thread.id).pipe(Effect.ignore));
        yield* waitStatus(worker.thread.id, "starting");
        yield* orchestration.setCharter(thread.workspaceId as WorkspaceId, {
          ...DEFAULT_CHARTER,
          workerModels: [GROK],
          autonomy: "supervised",
        });
        yield* TestClock.adjust("1 second");
        const late = yield* waitReal(
          "the late session",
          Effect.sync(() =>
            fake.sessions.slice(opens).find((s) => s.options.threadId === worker.thread.id),
          ),
        );
        yield* waitReal(
          "the late session closed",
          Effect.sync(() => late.closed),
        );
        expect(late.sent).toEqual([]);
        expect(yield* gatedOpens(worker.thread.id)).toEqual([]);
      }),
    ),
  );

  it.effect("refuses a model switch into Grok Build under the gate, at the check and at open", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const handlers = yield* threadHandlers;
        const { session } = yield* openOrchestrator(world);
        const worker = yield* spawn(session, { feature: "switch-in" });
        expect(worker.session.options.outwardGate).toBe("irreversible");
        yield* stopSilently(worker.session);
        yield* waitStatus(worker.thread.id, "idle");

        const checked = yield* Effect.flip(
          handlers["thread.startFreshOn"]({ threadId: worker.thread.id, model: GROK }),
        );
        expect(checked.message).toMatch(/cannot enforce Gram's outward approval gate/);
        // Past the check (a caller that skips it), the open itself refuses.
        const fresh = yield* Effect.exit(runtimes.startFreshOn(worker.thread.id, GROK));
        yield* settle;
        const opened = (yield* gatedOpens(worker.thread.id)).filter(
          (each) => each.options.model?.agent === "grok",
        );
        expect(opened).toEqual([]);
        expect(JSON.stringify(fresh)).toMatch(FULL_ONLY);
      }),
    ),
  );
});

describe.skipIf(!hasGit)("Antigravity workers", () => {
  const model = { agent: "antigravity", model: "fake-opus" } as const;

  it.effect("open under the gate, so lowering autonomy keeps them", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { thread } = yield* openOrchestrator(world);
        const session = yield* atAutonomy(thread, "full", { workerModels: [model] });
        const worker = yield* spawn(session, { feature: "gated-open" });
        expect(worker.session.options).toMatchObject({ audience: "worker", model });
        expect(worker.session.options.outwardGate).toBeUndefined();
        yield* worker.session.callTool("report", { state: "progress", summary: "Started." });
        yield* completeTurn(worker.session);
        yield* waitStatus(worker.thread.id, "idle");
        expect(yield* runtimes.restSession(worker.thread.id)).toBe("rested");
        yield* atAutonomy(thread, "supervised", { workerModels: [model] });
        yield* runtimes.send(worker.thread.id, { text: "Carry on." });
        const gated = yield* waitReal(
          "the gated session",
          Effect.map(gatedOpens(worker.thread.id), (opens) => opens[0]),
        );
        expect(gated.options).toMatchObject({ model, outwardGate: "all" });
      }),
    ),
  );
});

describe.skipIf(!hasGit)("Grok Build sessions under the decision hook", () => {
  it.effect(
    "refuses a Full worker's open while the hook is on, and one that turns on as it opens",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        let on = false;
        const hook = Layer.succeed(DecisionHook)({
          enabled: Effect.sync(() => on),
          decide: () => Effect.succeed({ id: "", decision: "allow" }),
        });
        yield* Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          const runtimes = yield* ThreadRuntimes;
          const { thread, worker } = yield* fullWorker(world);

          // A Full workspace still cannot start a fresh orchestrator under the host hook.
          on = true;
          const preview = yield* Effect.flip(
            (yield* Orchestration).taskPreflight({
              target: { workspaceId: thread.workspaceId! },
              orchestrator: GROK,
            }),
          );
          expect(preview.message).toMatch(/its host's policy asks before actions leave/);
          const move = yield* Effect.flip(
            (yield* Orchestration).handoff(thread.workspaceId!, "user", GROK, {
              fresh: true,
            }),
          );
          expect(move.message).toMatch(/its host's policy asks before actions leave/);

          // On before the open: refused there, in the hook's words.
          expect(yield* runtimes.restSession(worker.thread.id)).toBe("rested");
          const refused = yield* Effect.flip(
            runtimes.send(worker.thread.id, { text: "Under the hook." }),
          );
          expect(refused.message).toMatch(/its host's policy asks before actions leave/);
          expect(yield* gatedOpens(worker.thread.id)).toEqual([]);

          // On while it opens: the opened session is never admitted. The fake's open waits on the
          // test clock, so the hook turns on after the open was decided and before it returns.
          on = false;
          yield* fake.setOpenDelay("1 second");
          const opens = fake.sessions.length;
          yield* Effect.forkScoped(runtimes.startSession(worker.thread.id).pipe(Effect.ignore));
          yield* waitStatus(worker.thread.id, "starting");
          on = true;
          yield* TestClock.adjust("1 second");
          const late = yield* waitReal(
            "the late session",
            Effect.sync(() =>
              fake.sessions.slice(opens).find((s) => s.options.threadId === worker.thread.id),
            ),
          );
          yield* waitReal(
            "the late session closed",
            Effect.sync(() => late.closed),
          );
          expect(late.options.outwardGate).toBeUndefined();
          expect(late.sent).toEqual([]);
          yield* refusedWith(worker.thread.id, /its host's policy asks before actions leave/);
          expect(thread.role).toBe("orchestrator");
        }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hook))));
      }),
  );
});
