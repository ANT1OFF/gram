import { describe, expect, it } from "@effect/vitest";
import { type AgentModel, InvalidState, type ModelRef, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hasGit } from "../git/test-repo.ts";
import {
  makeWorld,
  openOrchestrator,
  spawn,
  waitReal,
  waitSent,
  waitStatus,
  withServer,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { notePrivacy, ONLY_READS } from "./readable-by.ts";
import { ThreadSettingsInboundLive } from "./thread-settings.ts";

const person = { id: "user-7", name: "Ada" };

const MODELS: ReadonlyArray<AgentModel> = [
  {
    id: "deep",
    displayName: "Deep",
    supportsEffort: true,
    efforts: ["low", "high", "max"],
    speeds: ["standard", "fast"],
  },
  { id: "small", displayName: "Small", supportsEffort: true, efforts: ["low", "high"] },
  { id: "plain", displayName: "Plain", supportsEffort: false },
];

const CODEX: AgentModel = {
  id: "fake-opus",
  displayName: "Fake Opus",
  supportsEffort: true,
  efforts: ["low", "high"],
};

/** The route's own handler over a server's threads, without its HTTP and token. */
const servedWith = (instead: Partial<ThreadRuntimes["Service"]>) =>
  Effect.gen(function* () {
    const handlers = new Map<string, EmbedHandler>();
    const hosts = yield* AgentHosts;
    const runtimes = yield* ThreadRuntimes;
    yield* Layer.build(
      ThreadSettingsInboundLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(EmbedInbound, {
              route: (_method, name, handler) =>
                Effect.sync(() => void handlers.set(name, handler)),
              respond: () => Effect.succeed(undefined),
            }),
            Layer.succeed(ThreadRuntimes)({ ...runtimes, ...instead }),
            Layer.succeed(AgentHosts)({
              ...hosts,
              get: (agent) =>
                hosts.get(agent).pipe(
                  Effect.map((host) => ({
                    ...host,
                    listModels: () => Effect.succeed(agent === "codex" ? [CODEX] : [...MODELS]),
                  })),
                ),
            }),
          ),
        ),
      ),
    );
    const handler = handlers.get("thread-settings")!;
    let latest = 0;
    return (
      threadId: ThreadId | string,
      settings: unknown,
      { as = person, revision = ++latest }: { as?: unknown; revision?: unknown } = {},
    ) =>
      handler({ person: as, threadId, revision, settings }).pipe(
        Effect.map(({ status, body }) => ({ status, ...(body as Record<string, unknown>) })),
      );
  });

const served = servedWith({});

describe.skipIf(!hasGit)("a thread's model, effort and mode set by a person outside", () => {
  it.effect(
    "are kept on the thread and used by its session, and what a new model can't take goes",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { session: orchestrator } = yield* openOrchestrator(world);
            const { thread, session } = yield* spawn(orchestrator, { feature: "msi" });
            yield* waitStatus(thread.id, "running");
            const store = yield* ThreadStore;
            const set = yield* served;
            const { id } = thread;

            expect(yield* set(id, { model: "Deep", effort: "max", mode: "plan" })).toEqual({
              status: 200,
              changed: true,
            });
            expect(yield* store.getThread(id)).toMatchObject({
              mode: "plan",
              model: { agent: thread.model.agent, model: "deep", variant: "max" },
            });
            expect(session.modes.at(-1)).toBe("plan");
            expect(session.models.at(-1)).toMatchObject({ model: "deep", variant: "max" });

            expect(yield* set(id, { model: "small" })).toMatchObject({ changed: true });
            expect((yield* store.getThread(id)).model).not.toHaveProperty("variant");
            expect((yield* store.getThread(id)).mode).toBe("plan");

            const mine = (yield* store.listActorEvents({ limit: 20 })).filter(
              ({ action }) => action === "thread.settings",
            );
            expect(mine).toHaveLength(2);
            expect(mine.every(({ actor }) => actor.id === person.id)).toBe(true);
          }),
        );
      }),
  );

  it.effect("are refused where the model can't, and change nothing then", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { session: orchestrator } = yield* openOrchestrator(world);
          const { thread } = yield* spawn(orchestrator, { feature: "msi" });
          yield* waitStatus(thread.id, "running");
          const store = yield* ThreadStore;
          const set = yield* served;
          const { id } = thread;
          const before = yield* store.getThread(id);

          expect(yield* set(id, { model: "nope", mode: "plan" })).toEqual({
            status: 409,
            error: `nope isn't available for ${thread.model.agent}.`,
          });
          expect(yield* set(id, { model: "small", effort: "max" })).toEqual({
            status: 409,
            error: "small takes the efforts low, high.",
          });
          expect(yield* set(id, { model: "plain", effort: "low" })).toEqual({
            status: 409,
            error: "plain has no reasoning effort setting.",
          });
          yield* (yield* FakeAgentControl).setRefusedModes(["plan"]);
          expect(yield* set(id, { model: "small", mode: "plan" })).toMatchObject({ status: 409 });
          yield* (yield* FakeAgentControl).setRefusedModes([]);
          const unswitchable = yield* servedWith({
            setModel: () => Effect.fail(new InvalidState({ message: "Not now." })),
          });
          expect(yield* unswitchable(id, { model: "small", mode: "plan" })).toEqual({
            status: 409,
            error: "Not now.",
          });
          const after = yield* store.getThread(id);
          expect([after.mode, after.model]).toEqual([before.mode, before.model]);
        }),
      );
    }),
  );

  it.effect("take the latest choice, whichever order they arrive in", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread } = yield* openOrchestrator(world);
          const store = yield* ThreadStore;
          const set = yield* served;
          expect(yield* set(thread.id, { effort: "nope" }, { revision: 9 })).toMatchObject({
            status: 400,
          });
          expect(yield* set(thread.id, { model: "deep" }, { revision: 5 })).toMatchObject({
            changed: true,
          });
          for (const revision of [4, 5])
            expect(yield* set(thread.id, { model: "small" }, { revision })).toEqual({
              status: 200,
              changed: false,
            });
          expect((yield* store.getThread(thread.id)).model.model).toBe("deep");
        }),
      );
    }),
  );

  it.effect(
    "move a thread to another agent once its turn has ended, and tell it what it needs",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { session: orchestrator } = yield* openOrchestrator(world);
            const { thread, session } = yield* spawn(orchestrator, { feature: "msi" });
            yield* waitStatus(thread.id, "running");
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            const fake = yield* FakeAgentControl;
            yield* fake.setNativeGateReady(true);
            const set = yield* served;
            const { id } = thread;
            const choice = { agent: "codex", model: "fake-opus", mode: "acceptEdits" };

            expect(yield* set(id, { agent: "codex" })).toMatchObject({ status: 409 });
            expect(yield* set(id, choice, { revision: 7 })).toEqual({
              status: 409,
              busy: "working",
              error:
                "The thread moves to its new agent once its turn has ended. Send this again then.",
            });
            expect(yield* store.getThread(id)).toMatchObject({
              model: thread.model,
              mode: thread.mode,
            });

            yield* session.completeTurn("Built it.");
            yield* waitSent(id, 2);
            yield* session.completeTurn("Nothing left.");
            yield* waitStatus(id, "idle");
            expect(yield* set(id, choice, { revision: 7 })).toEqual({ status: 200, changed: true });
            expect(yield* store.getThread(id)).toMatchObject({
              mode: "acceptEdits",
              model: { agent: "codex", model: "fake-opus" },
            });
            expect(session.closed).toBe(true);

            yield* runtimes.send(id, { text: "now test it" });
            const next = yield* waitReal(
              "the turn on Codex",
              fake.latest(id).pipe(Effect.map((s) => s !== session && s.sent.length === 1 && s)),
            );
            const told = next.sent[0]!.text;
            expect(told).toContain("continues here in a fresh Codex session");
            expect(told).toContain("## Facts from Gram");
            expect(told).toContain(`- Title: ${thread.title}`);
            expect(told).toContain("Built it.");
            expect(told.endsWith("now test it")).toBe(true);
          }),
        );
      }),
  );

  it.effect("move an orchestrator after it saved its memory, and never leave it halfway", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread, session } = yield* openOrchestrator(world);
          const store = yield* ThreadStore;
          const set = yield* served;
          const { id } = thread;
          yield* (yield* FakeAgentControl).setNativeGateReady(true);
          yield* session.completeTurn("Ready.");
          yield* waitStatus(id, "idle");
          const saving = { status: 409, busy: "saving" };
          const choice = { agent: "codex", model: "fake-opus" };

          expect(yield* set(id, choice, { revision: 3 })).toMatchObject(saving);
          yield* waitSent(id, 2);
          expect(yield* set(id, choice, { revision: 3 })).toMatchObject(saving);
          const back = { agent: "claude", model: thread.model.model };
          expect(yield* set(id, back, { revision: 4 })).toMatchObject(saving);
          expect((yield* store.getThread(id)).model).toEqual(thread.model);
          yield* session.completeTurn("Saved.");
          yield* waitReal(
            "the move",
            set(id, choice, { revision: 3 }).pipe(Effect.map(({ status }) => status === 200)),
          );
          expect((yield* store.getThread(id)).model).toMatchObject(choice);
        }),
      );
    }),
  );

  it.effect("open an archived thread they move, and leave the mode as it was when refused", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { session: orchestrator } = yield* openOrchestrator(world);
          const { thread, session } = yield* spawn(orchestrator, { feature: "msi" });
          const { id } = thread;
          yield* session.completeTurn("Built it.");
          yield* waitSent(id, 2);
          yield* session.completeTurn("Nothing left.");
          yield* waitStatus(id, "idle");
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          yield* (yield* FakeAgentControl).setNativeGateReady(true);
          yield* runtimes.updateThread(id, (t) => ({
            ...t,
            parked: true,
            model: { ...t.model, variant: "high" },
          }));
          const choice = { agent: "codex", model: "fake-opus", mode: "acceptEdits" };
          const asked: Array<ModelRef> = [];
          const refusing = yield* servedWith({
            startFreshOn: (_id, model) => {
              asked.push(model);
              return Effect.fail(new InvalidState({ message: "Background work." }));
            },
          });
          expect(yield* refusing(id, choice)).toMatchObject({ error: "Background work." });
          expect(asked).toEqual([{ agent: "codex", model: "fake-opus", variant: "high" }]);
          expect(yield* store.getThread(id)).toMatchObject({ mode: thread.mode, parked: true });

          yield* runtimes.updateThread(id, (t) => ({ ...t, parked: true, model: thread.model }));
          const set = yield* served;
          expect(yield* set(id, choice, { revision: 5 })).toMatchObject({ status: 200 });
          const moved = yield* store.getThread(id);
          expect(moved.parked).toBe(false);
          expect(moved).toMatchObject({ mode: "acceptEdits", model: { agent: "codex" } });
        }),
      );
    }),
  );

  it.effect("move an orchestrator whose agent can't save its memory any more", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread, session } = yield* openOrchestrator(world);
          const store = yield* ThreadStore;
          const { id } = thread;
          yield* (yield* FakeAgentControl).setNativeGateReady(true);
          yield* session.completeTurn("Ready.");
          yield* waitStatus(id, "idle");
          const set = yield* servedWith({
            switchNotePlan: () =>
              Effect.succeed({ mode: "limit" as const, limit: { reason: "usage" as const } }),
          });
          const choice = { agent: "codex", model: "fake-opus" };

          yield* waitReal(
            "the move",
            set(id, choice, { revision: 3 }).pipe(Effect.map(({ status }) => status === 200)),
          );
          expect((yield* store.getThread(id)).model).toMatchObject(choice);
          expect(session.sent).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("aren't set by a reader, for a stranger, or to a mode no start offers", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread, workspaceId } = yield* openOrchestrator(world);
          const set = yield* served;
          expect((yield* set("nowhere", { model: "deep" })).status).toBe(404);
          for (const wrong of [{}, { mode: "dontAsk" }, { speed: "fast" }, undefined])
            expect((yield* set(thread.id, wrong)).status).toBe(400);
          for (const revision of [0, 1.5, "2"])
            expect((yield* set(thread.id, { model: "deep" }, { revision })).status).toBe(400);
          notePrivacy({ id: thread.id, readableBy: "user-1", readers: [person.id], workspaceId });
          expect(yield* set(thread.id, { model: "deep" })).toEqual({
            status: 409,
            error: ONLY_READS,
          });
          expect((yield* set(thread.id, { model: "deep" }, { as: { id: "user-9" } })).status).toBe(
            404,
          );
          expect((yield* set(thread.id, { model: "deep" }, { as: { id: "user-1" } })).status).toBe(
            200,
          );
        }),
      );
    }),
  );
});
