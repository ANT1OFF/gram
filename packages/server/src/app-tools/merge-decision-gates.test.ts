// A merge's card or the host's policy ending the call unapproved is a decision on the pull request:
// `declined` when a person or the policy said no, `uncertain` when nobody did. Invented offline
// tool and repository: no GitHub, CLI account or real merge.
import { describe, expect, it } from "@effect/vitest";
import { AppToolError } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { makeRuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { AppToolRegistry, defineAppTool } from "./registry.ts";

const pr = { repo: "acme/app", number: 7 };

/** A host that refuses every merge (`refuse`), or asks a person once and takes their answer (`ask`). */
const hostThat = (answer: "refuse" | "ask") =>
  Layer.succeed(DecisionHook)({
    enabled: Effect.succeed(true),
    decide: (question) =>
      Effect.succeed(
        answer === "refuse"
          ? { id: "d1", decision: "refuse" as const, reason: "Merges are frozen." }
          : question.approval === undefined
            ? { id: "d1", decision: "ask" as const }
            : { id: "d2", decision: "allow" as const },
      ),
  });

const setup = (fails = false) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    let executed = false;
    yield* registry.register([
      defineAppTool({
        descriptor: { name: "merge_when_ready", class: "outward", description: "Merge #7." },
        input: Schema.Struct({}),
        decision: () => ({ action: "pr.merge", detail: { ...pr } }),
        mergeDecisionOf: (threadId) => ({ ...pr, owner: threadId }),
        handle: () =>
          fails
            ? Effect.fail(new AppToolError({ tool: "merge_when_ready", message: "gh failed" }))
            : Effect.sync(() => {
                executed = true;
                return { armed: true };
              }),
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
    const call = yield* Effect.forkScoped(Effect.exit(tool.run({})));
    const card = yield* waitFor("card", store.listRequests(thread.id).pipe(Effect.map(([r]) => r)));
    const endTurn = Effect.gen(function* () {
      const session = yield* (yield* FakeAgentControl).latest(thread.id);
      yield* session.emit({ type: "turnEnd", reason: "completed" });
    });
    const answer = (decision: "allow" | "deny") =>
      runtimes.respond(thread.id, card.id, { kind: "approval", decision, scope: "once" });
    return { store, thread, call, endTurn, answer, executed: () => executed };
  });

describe("a merge card or host policy ending unapproved", () => {
  const gram = makeRuntimeTestLayer();

  it.effect("a person's rejection of Gram's card is declined on the pull request", () =>
    Effect.gen(function* () {
      const { store, thread, call, answer, executed } = yield* setup();
      yield* answer("deny");
      yield* Fiber.join(call);
      expect(executed()).toBe(false);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "declined",
        actor: "user",
        owner: thread.id,
      });
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a card withdrawn unanswered is uncertain, never a person's decline", () =>
    Effect.gen(function* () {
      const { store, thread, call, endTurn, executed } = yield* setup();
      yield* endTurn;
      yield* Fiber.join(call);
      expect(executed()).toBe(false);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "runtime",
        owner: thread.id,
      });
    }).pipe(Effect.provide(gram)),
  );

  it.effect("an approved call that then fails decides nothing here", () =>
    Effect.gen(function* () {
      const { store, call, answer } = yield* setup(true);
      yield* answer("allow");
      const exit = yield* Fiber.join(call);
      expect(exit._tag).toBe("Failure");
      expect(yield* store.prMergeDecision(pr)).toBeUndefined();
    }).pipe(Effect.provide(gram)),
  );

  it.effect("the host's policy refusing it is declined by the host, with no card", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const registry = yield* AppToolRegistry;
      yield* registry.register([
        defineAppTool({
          descriptor: { name: "merge_when_ready", class: "outward", description: "Merge #7." },
          input: Schema.Struct({}),
          decision: () => ({ action: "pr.merge", detail: { ...pr } }),
          mergeDecisionOf: (threadId) => ({ ...pr, owner: threadId }),
          handle: () => Effect.die("the host refused it"),
        }),
      ]);
      const thread = yield* runtimes.create({
        projectRoot: "/work/invented",
        checkout: { kind: "main", path: "/work/invented" },
      });
      const refused = yield* registry
        .forTransport(thread.id)
        .find((t) => t.descriptor.name === "merge_when_ready")!
        .run({})
        .pipe(Effect.flip);
      expect(refused.message).toContain("Merges are frozen.");
      expect(yield* store.listRequests(thread.id)).toEqual([]);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "declined",
        actor: "host",
        owner: thread.id,
      });
    }).pipe(Effect.provide(gram.pipe(Layer.provide(hostThat("refuse"))))),
  );

  for (const ending of ["declined", "withdrawn"] as const)
    it.effect(
      `the host's card ${ending} is ${ending === "declined" ? "declined" : "uncertain"}`,
      () =>
        Effect.gen(function* () {
          const { store, thread, call, answer, endTurn, executed } = yield* setup();
          yield* ending === "declined" ? answer("deny") : endTurn;
          yield* Fiber.join(call);
          expect(executed()).toBe(false);
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: ending === "declined" ? "declined" : "uncertain",
            actor: "host",
            owner: thread.id,
          });
        }).pipe(Effect.provide(gram.pipe(Layer.provide(hostThat("ask"))))),
    );
});
