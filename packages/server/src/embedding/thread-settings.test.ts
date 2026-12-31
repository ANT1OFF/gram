import { describe, expect, it } from "@effect/vitest";
import { type AgentModel, InvalidState, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hasGit } from "../git/test-repo.ts";
import {
  makeWorld,
  openOrchestrator,
  spawn,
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
                    listModels: () => Effect.succeed([...MODELS]),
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
