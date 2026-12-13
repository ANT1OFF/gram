// A stop or decline recorded once a merge of its pull request was launched comes too late to hold
// that merge back, and every caller that records one says so: the host's policy refusing the merge,
// a person rejecting its card (to the person as well as to the call), and a rejection the host asks
// again after. Invented offline tool and repository: no GitHub, CLI account or real merge.
import { describe, expect, it } from "@effect/vitest";
import { type ServerEvent, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { ActingPerson } from "../embedding/person.ts";
import { EventHub } from "../events/event-hub.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import { makeRuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { AppToolRegistry, defineAppTool } from "./registry.ts";

const pr = { repo: "acme/app", number: 7 };
const IN_FLIGHT = "acme/app#7 had already been launched";

/** The host's policy: refusing every merge, or asking a person twice and then unreachable. */
const host = (then: "refuse" | "askTwiceThenUnreachable") => {
  let asked = 0;
  return Layer.succeed(DecisionHook)({
    enabled: Effect.succeed(true),
    decide: () =>
      Effect.sync(() => {
        asked++;
        if (then === "refuse")
          return { id: "d1", decision: "refuse" as const, reason: "Merges are frozen." };
        return asked <= 2
          ? { id: `d${asked}`, decision: "ask" as const }
          : {
              id: `d${asked}`,
              decision: "refuse" as const,
              reason: "The policy service is down.",
              unavailable: true as const,
            };
      }),
  });
};

/** A merge of #7 launched past its last check, by another thread. */
const launched = ThreadStore.pipe(
  Effect.flatMap((store) =>
    store.putMergeFence({
      key: "acme/app#main",
      moved: [],
      pending: { pr, threadId: ThreadId.make("launcher"), head: "h", at: 1 },
    }),
  ),
);

/** A running thread calling an invented `merge_when_ready` on #7; its call, its cards, the events. */
const calling = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const store = yield* ThreadStore;
  const registry = yield* AppToolRegistry;
  const hub = yield* EventHub;
  const events: Array<ServerEvent> = [];
  yield* Effect.forkScoped(
    Stream.runForEach(
      hub.serverEvents(Effect.succeed<ServerEvent>({ type: "threads.snapshot", threads: [] })),
      (e) => Effect.sync(() => void events.push(e)),
    ),
  );
  yield* waitFor(
    "the subscription",
    Effect.sync(() => events.length > 0),
  );
  yield* registry.register([
    defineAppTool({
      descriptor: { name: "merge_when_ready", class: "outward", description: "Merge #7." },
      input: Schema.Struct({}),
      decision: () => ({ action: "pr.merge", detail: { ...pr } }),
      mergeDecisionOf: (threadId) => ({ ...pr, owner: threadId }),
      handle: () => Effect.succeed({ armed: true }),
    }),
  ]);
  const thread = yield* runtimes.create({
    projectRoot: "/work/invented",
    checkout: { kind: "main", path: "/work/invented" },
    model: { agent: "codex", model: "gpt-6.1-sol" },
  });
  yield* runtimes.send(thread.id, { text: "invented turn" });
  yield* waitFor("running", runtimes.status(thread.id).pipe(Effect.map((s) => s === "running")));
  const tool = registry
    .forTransport(thread.id)
    .find((t) => t.descriptor.name === "merge_when_ready")!;
  const call = Effect.forkScoped(Effect.exit(tool.run({})));
  const answer = (decision: "allow" | "deny") =>
    waitFor("a card", store.listRequests(thread.id).pipe(Effect.map(([r]) => r))).pipe(
      Effect.flatMap((card) =>
        runtimes.respond(thread.id, card.id, { kind: "approval", decision, scope: "once" }),
      ),
    );
  return { thread, store, call, deny: answer("deny"), allow: answer("allow"), events };
});

const messageOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "";

describe("a veto recorded after its merge was launched", () => {
  const gram = makeRuntimeTestLayer();

  it.effect("the host's policy refusing it says the merge may still land", () =>
    Effect.gen(function* () {
      const { store, call } = yield* calling;
      yield* launched;
      const refused = messageOf(yield* Fiber.join(yield* call));
      expect(refused).toContain("Merges are frozen.");
      expect(refused).toContain(IN_FLIGHT);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "declined", actor: "host" });
    }).pipe(Effect.provide(gram.pipe(Layer.provide(host("refuse"))))),
  );

  it.effect("so does that refusal recorded apart, when the exchange's ending can't be", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TRIGGER keep_exchange BEFORE DELETE ON pr_merge_requests
        BEGIN SELECT RAISE(ABORT, 'invented failure'); END`;
      const { store, call } = yield* calling;
      yield* launched;
      const refused = messageOf(yield* Fiber.join(yield* call));
      expect(refused).toContain("Merges are frozen.");
      expect(refused).toContain(IN_FLIGHT);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "declined", actor: "host" });
    }).pipe(Effect.provide(gram.pipe(Layer.provide(host("refuse"))))),
  );

  it.effect("a person rejecting its card is told so, as well as the call", () =>
    Effect.gen(function* () {
      const { thread, call, deny, events } = yield* calling;
      const running = yield* call;
      yield* launched;
      yield* deny;
      expect(messageOf(yield* Fiber.join(running))).toContain(IN_FLIGHT);
      expect(events.find((e) => e.type === "notify" && e.title.includes(IN_FLIGHT))).toMatchObject({
        type: "notify",
        threadId: thread.id,
      });
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a rejection the host asks again after keeps saying so to the end", () =>
    Effect.gen(function* () {
      const { store, call, deny, allow } = yield* calling;
      const running = yield* call;
      yield* launched;
      // A named person, so the host asks again; allowed then, it can't be reached, which decides
      // nothing more.
      yield* deny.pipe(Effect.provideService(ActingPerson, "member-2"));
      yield* allow.pipe(Effect.provideService(ActingPerson, "member-2"));
      const refused = messageOf(yield* Fiber.join(running));
      expect(refused).toContain("The policy service is down.");
      expect(refused).toContain(IN_FLIGHT);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "declined" });
    }).pipe(Effect.provide(gram.pipe(Layer.provide(host("askTwiceThenUnreachable"))))),
  );
});
