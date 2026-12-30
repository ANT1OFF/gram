// Whose words a workspace holds after an agent's own tool changed its settings.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ActingPerson } from "../embedding/person.ts";
import {
  makeWorld,
  openOrchestrator,
  serverLayer,
  waitReal,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ofThread } from "../persistence/words-sources.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { settingsAppToolsLayer } from "./chat-tools.ts";

it.effect("are its thread's, not those of who said yes to it", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const server = serverLayer(world);
    const context = yield* Layer.build(settingsAppToolsLayer().pipe(Layer.provideMerge(server)));
    yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { thread, workspaceId } = yield* openOrchestrator(world);
      const before = yield* store.workspaceActs(workspaceId);
      const tool = (yield* AppToolRegistry)
        .forTransport(thread.id, "orchestrator")
        .find(({ descriptor }) => descriptor.name === "settings_propose")!;
      const change = { op: "set", key: "workspace.maxConcurrentWorkers", value: 4 };
      const asked = yield* tool
        .run({ changes: [change] })
        .pipe(Effect.provideService(ActingPerson, "u-ada"), Effect.forkScoped);
      const card = yield* waitReal(
        "the card",
        store.listRequests(thread.id).pipe(Effect.map(([request]) => request ?? false)),
      );
      yield* (yield* ThreadRuntimes).respond(thread.id, card.id, {
        kind: "approval",
        decision: "allow",
        scope: "once",
      });
      yield* Fiber.join(asked);
      const after = yield* store.workspaceActs(workspaceId);
      const marked = Object.keys(after).filter((source) => after[source] !== before[source]);
      expect(marked).toEqual([ofThread(thread.id)]);
    }).pipe(Effect.provide(context));
  }).pipe(Effect.scoped),
);
