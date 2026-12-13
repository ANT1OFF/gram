// A merge's card or the host's policy ending the call unapproved is a decision on the pull request:
// `declined` when a person or the policy said no, `uncertain` when nobody did. A rejection on a
// card the host asks again after is kept, and a record that can't be written never hides why the
// call ended. Invented offline tool and repository: no GitHub, CLI account or real merge.
import { describe, expect, it } from "@effect/vitest";
import { AppToolError } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { DecisionHook, makeDecisionHook } from "../embedding/decision-hook.ts";
import { ActingPerson } from "../embedding/person.ts";
import { SqlClient } from "../platform/unstable.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { makeRuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { AppToolRegistry, defineAppTool } from "./registry.ts";

const pr = { repo: "acme/app", number: 7 };

/**
 * A host that refuses every merge (`refuse`), asks a person once and takes their answer (`ask`),
 * or asks twice before it allows (`askTwice`).
 */
const hostThat = (answer: "refuse" | "ask" | "askTwice") => {
  let asked = 0;
  return Layer.succeed(DecisionHook)({
    enabled: Effect.succeed(true),
    decide: () =>
      Effect.sync(() => {
        asked++;
        if (answer === "refuse")
          return { id: "d1", decision: "refuse" as const, reason: "Merges are frozen." };
        const asks = answer === "ask" ? 1 : 2;
        return asked <= asks
          ? { id: `d${asked}`, decision: "ask" as const }
          : { id: `d${asked}`, decision: "allow" as const };
      }),
  });
};

/** The real hook over an endpoint nobody listens on: it can't be asked at all. */
const unreachableHost = Layer.succeed(DecisionHook)(
  makeDecisionHook({ url: "http://127.0.0.1:1/decide" }, Effect.succeed(true), undefined, 2_000),
);

/** Makes every write of a merge decision fail, as a busy or full database would. */
const refuseDecisionWrites = SqlClient.SqlClient.pipe(
  Effect.flatMap(
    (sql) => sql`CREATE TRIGGER refuse BEFORE INSERT ON pr_merge_decisions
      BEGIN SELECT RAISE(ABORT, 'invented failure'); END`,
  ),
);

const setup = (
  options: {
    readonly fails?: boolean;
    readonly moot?: boolean;
    readonly binding?: "transport" | "session";
  } = {},
) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    const closed = yield* Deferred.make<string>();
    let executed = false;
    yield* registry.register([
      defineAppTool({
        descriptor: { name: "merge_when_ready", class: "outward", description: "Merge #7." },
        input: Schema.Struct({}),
        decision: () => ({ action: "pr.merge", detail: { ...pr } }),
        mergeDecisionOf: (threadId) => ({ ...pr, owner: threadId }),
        ...(options.moot === true
          ? {
              sharedCard: () => Effect.succeed({ key: "acme/app#7", moot: Deferred.await(closed) }),
            }
          : {}),
        handle: () =>
          options.fails === true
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
    const tool = (
      options.binding === "session"
        ? registry.forSession(thread.id)
        : registry.forTransport(thread.id)
    ).find((t) => t.descriptor.name === "merge_when_ready")!;
    const call = yield* Effect.forkScoped(Effect.exit(tool.run({})));
    const nextCard = waitFor("card", store.listRequests(thread.id).pipe(Effect.map(([r]) => r)));
    yield* nextCard;
    const endTurn = Effect.gen(function* () {
      const session = yield* (yield* FakeAgentControl).latest(thread.id);
      yield* session.emit({ type: "turnEnd", reason: "completed" });
    });
    /** Answers the card waiting now. */
    const answer = (decision: "allow" | "deny") =>
      Effect.flatMap(nextCard, (card) =>
        runtimes.respond(thread.id, card.id, { kind: "approval", decision, scope: "once" }),
      );
    return {
      store,
      thread,
      call,
      endTurn,
      answer,
      close: Deferred.succeed(closed, "acme/app#7 closed while the user was being asked."),
      executed: () => executed,
    };
  });

/** The message the call ended with. */
const messageOf = (exit: Exit.Exit<unknown, AppToolError>) =>
  Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "";

describe("a merge card or host policy ending unapproved", () => {
  const gram = makeRuntimeTestLayer();

  for (const binding of ["transport", "session"] as const)
    it.effect(
      `a person's rejection of Gram's card is declined on the pull request (${binding})`,
      () =>
        Effect.gen(function* () {
          const { store, thread, call, answer, executed } = yield* setup({ binding });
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

  it.effect("a card withdrawn because the PR closed meanwhile is uncertain", () =>
    Effect.gen(function* () {
      const { store, call, close, executed } = yield* setup({ moot: true });
      yield* close;
      expect(messageOf(yield* Fiber.join(call))).toContain("closed while the user was being asked");
      expect(executed()).toBe(false);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "runtime",
      });
    }).pipe(Effect.provide(gram)),
  );

  it.effect("an approved call that then fails decides nothing here", () =>
    Effect.gen(function* () {
      const { store, call, answer } = yield* setup({ fails: true });
      yield* answer("allow");
      const exit = yield* Fiber.join(call);
      expect(exit._tag).toBe("Failure");
      expect(yield* store.prMergeDecision(pr)).toBeUndefined();
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a rejection it can't record still ends the call, saying both", () =>
    Effect.gen(function* () {
      yield* refuseDecisionWrites;
      const { store, call, answer, executed } = yield* setup();
      yield* answer("deny");
      const message = messageOf(yield* Fiber.join(call));
      expect(message).toContain("declined merge_when_ready");
      expect(message).toContain("couldn't record this on the pull request's merge record");
      expect(message).toContain("invented failure");
      expect(executed()).toBe(false);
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

  it.effect("a host that can't be asked is uncertain, and leaves an earlier stop", () =>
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
          handle: () => Effect.die("nobody allowed it"),
        }),
      ]);
      const run = (id: Parameters<typeof registry.forTransport>[0]) =>
        registry
          .forTransport(id)
          .find((t) => t.descriptor.name === "merge_when_ready")!
          .run({})
          .pipe(Effect.flip);
      const first = yield* runtimes.create({
        projectRoot: "/work/invented",
        checkout: { kind: "main", path: "/work/invented" },
      });
      expect((yield* run(first.id)).message).toContain(
        "couldn't reach the host's decision service",
      );
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "uncertain", actor: "host" });
      yield* store.recordPrMergeDecision({ ...pr, kind: "stopped", actor: "user" });
      yield* run(first.id);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "stopped", actor: "user" });
    }).pipe(Effect.provide(gram.pipe(Layer.provide(unreachableHost)))),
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

  it.effect("a rejection the host asks again after is kept, though a later answer allows it", () =>
    Effect.gen(function* () {
      const { store, thread, call, answer, executed } = yield* setup();
      // Answered by a named person, so the host may ask again rather than end it there.
      yield* answer("deny").pipe(Effect.provideService(ActingPerson, "member-2"));
      expect(yield* waitFor("the rejection kept", store.prMergeDecision(pr))).toMatchObject({
        kind: "declined",
        actor: "host",
        owner: thread.id,
      });
      // The host's second card, then Gram's own.
      yield* answer("allow").pipe(Effect.provideService(ActingPerson, "member-2"));
      yield* answer("allow");
      expect((yield* Fiber.join(call))._tag).toBe("Success");
      expect(executed()).toBe(true);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "declined" });
    }).pipe(Effect.provide(gram.pipe(Layer.provide(hostThat("askTwice"))))),
  );
});
