// A merge's card is reserved on its pull request before it is shown, and never shown if it can't
// be. The card or the host's policy ending the call unapproved is a decision on the pull request:
// `declined` when a person or the policy said no, `uncertain` when nobody did. A rejection on a
// card the host asks again after is kept, and a record that can't be written never hides why the
// call ended. Invented offline tool and repository: no GitHub, CLI account or real merge.
import { describe, expect, it } from "@effect/vitest";
import { AppToolError, ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { DecisionHook, makeDecisionHook } from "../embedding/decision-hook.ts";
import { ActingPerson } from "../embedding/person.ts";
import { MergeDecisionAtStake } from "../persistence/pr-merge-decisions.ts";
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

/**
 * A host that asks a person, then takes its time over the answer (`secondAsked`) and says what
 * the test gives it (`secondAnswer`), then allows whatever comes after.
 */
const slowSecondHost = (
  secondAsked: Deferred.Deferred<void>,
  secondAnswer: Deferred.Deferred<"ask" | "refuse">,
) =>
  Layer.effect(DecisionHook)(
    Effect.sync(() => {
      let asked = 0;
      return {
        enabled: Effect.succeed(true),
        decide: () =>
          Effect.gen(function* () {
            asked++;
            if (asked === 1) return { id: "d1", decision: "ask" as const };
            if (asked > 2) return { id: `d${asked}`, decision: "allow" as const };
            yield* Deferred.succeed(secondAsked, undefined);
            const then = yield* Deferred.await(secondAnswer);
            return then === "ask"
              ? { id: "d2", decision: "ask" as const }
              : { id: "d2", decision: "refuse" as const, reason: "Not now." };
          }),
      };
    }),
  );

/**
 * A host that asks a person once, then answers `then`, running `probe.during` each time it is
 * asked, for a test to look at the merge record mid-exchange.
 */
const probedHost = (probe: { during: Effect.Effect<void> }, then: "allow" | "refuse") => {
  let asked = 0;
  return Layer.succeed(DecisionHook)({
    enabled: Effect.succeed(true),
    decide: () =>
      Effect.gen(function* () {
        asked++;
        yield* probe.during;
        if (asked === 1) return { id: "d1", decision: "ask" as const };
        return then === "allow"
          ? { id: `d${asked}`, decision: "allow" as const }
          : { id: `d${asked}`, decision: "refuse" as const, reason: "Not this one." };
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

/** Makes only a decline fail to be written, so the card's reservation before it still is. */
const refuseDeclines = SqlClient.SqlClient.pipe(
  Effect.flatMap((sql) =>
    Effect.all([
      sql`CREATE TRIGGER refuse_new BEFORE INSERT ON pr_merge_decisions WHEN NEW.kind = 'declined'
        BEGIN SELECT RAISE(ABORT, 'invented failure'); END`,
      sql`CREATE TRIGGER refuse_kept BEFORE UPDATE ON pr_merge_decisions WHEN NEW.kind = 'declined'
        BEGIN SELECT RAISE(ABORT, 'invented failure'); END`,
    ]),
  ),
);

/** Counts each write of a `declined` decision from here on (`declinesWritten`). */
const countDeclines = SqlClient.SqlClient.pipe(
  Effect.flatMap((sql) =>
    Effect.all([
      sql`CREATE TABLE declines_written (n INTEGER)`,
      sql`CREATE TRIGGER count_new AFTER INSERT ON pr_merge_decisions WHEN NEW.kind = 'declined'
        BEGIN INSERT INTO declines_written VALUES (1); END`,
      sql`CREATE TRIGGER count_kept AFTER UPDATE ON pr_merge_decisions WHEN NEW.kind = 'declined'
        BEGIN INSERT INTO declines_written VALUES (1); END`,
    ]),
  ),
);

const declinesWritten = SqlClient.SqlClient.pipe(
  Effect.flatMap((sql) => sql<{ readonly n: number }>`SELECT count(*) AS n FROM declines_written`),
  Effect.map(([row]) => row?.n ?? 0),
);

/** How many merge cards are open on the pull request. */
const openMergeCards = SqlClient.SqlClient.pipe(
  Effect.flatMap((sql) => sql<{ readonly n: number }>`SELECT count(*) AS n FROM pr_merge_requests`),
  Effect.map(([row]) => row?.n ?? 0),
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
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: "uncertain",
            actor: "pending",
            owner: thread.id,
          });
          expect(yield* openMergeCards).toBe(1);
          yield* answer("deny");
          yield* Fiber.join(call);
          expect(executed()).toBe(false);
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: "declined",
            actor: "user",
            owner: thread.id,
          });
          expect(yield* openMergeCards).toBe(0);
        }).pipe(Effect.provide(gram)),
    );

  it.effect("a person's rejection is on the record before the card's caller hears of it", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const thread = yield* runtimes.create({
        projectRoot: "/work/invented",
        checkout: { kind: "main", path: "/work/invented" },
      });
      // Only the card itself knows the merge at stake here: no tool is left to record anything.
      const asking = yield* Effect.forkScoped(
        runtimes
          .requestApproval(thread.id, "anyone", {
            toolName: "mcp__gram__merge_when_ready",
            displayName: "merge_when_ready",
            input: {},
            suggestions: [],
          })
          .pipe(
            Effect.provideService(MergeDecisionAtStake, {
              pr: { ...pr, owner: thread.id },
              decliner: "user",
            }),
            // What the record holds the moment the caller hears the answer.
            Effect.flatMap((answered) =>
              Effect.map(store.prMergeDecision(pr), (row) => ({ answered, row })),
            ),
          ),
      );
      const card = yield* waitFor(
        "the card",
        store.listRequests(thread.id).pipe(Effect.map(([r]) => r)),
      );
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "pending",
      });
      expect(yield* openMergeCards).toBe(1);
      yield* runtimes.respond(thread.id, card.id, {
        kind: "approval",
        decision: "deny",
        scope: "once",
      });
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "declined",
        actor: "user",
        owner: thread.id,
      });
      expect(yield* openMergeCards).toBe(0);
      const { answered, row } = yield* Fiber.join(asking);
      expect(answered.decision).toBe("deny");
      expect(row).toMatchObject({ kind: "declined", actor: "user" });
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
      expect(yield* openMergeCards).toBe(0);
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

  it.effect("an approved call that then fails decides nothing past its card's reservation", () =>
    Effect.gen(function* () {
      const { store, call, answer } = yield* setup({ fails: true });
      yield* answer("allow");
      const exit = yield* Fiber.join(call);
      expect(exit._tag).toBe("Failure");
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "pending",
      });
      expect(yield* openMergeCards).toBe(0);
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a card whose reservation can't be written is never shown", () =>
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
            Effect.sync(() => {
              executed = true;
            }),
        }),
      ]);
      const thread = yield* runtimes.create({
        projectRoot: "/work/invented",
        checkout: { kind: "main", path: "/work/invented" },
      });
      yield* refuseDecisionWrites;
      const refused = yield* registry
        .forTransport(thread.id)
        .find((t) => t.descriptor.name === "merge_when_ready")!
        .run({})
        .pipe(Effect.flip);
      expect(refused.message).toContain("Gram didn't ask");
      expect(refused.message).toContain("invented failure");
      expect(executed).toBe(false);
      expect(yield* store.listRequests(thread.id)).toEqual([]);
      expect(yield* openMergeCards).toBe(0);
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a rejection it can't record keeps the card open, and an answer after ends it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { store, thread, call, answer, executed } = yield* setup();
      yield* refuseDeclines;
      const refused = yield* answer("deny").pipe(Effect.flip);
      expect(refused.message).toContain("couldn't record this rejection");
      expect(refused.message).toContain("invented failure");
      // Nothing was acknowledged: the card, its reservation and the call all wait still.
      expect(yield* store.listRequests(thread.id)).toHaveLength(1);
      expect(yield* openMergeCards).toBe(1);
      expect(call.pollUnsafe()).toBeUndefined();
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "pending",
      });
      yield* sql`DROP TRIGGER refuse_new`;
      yield* sql`DROP TRIGGER refuse_kept`;
      yield* answer("deny");
      expect(messageOf(yield* Fiber.join(call))).toContain("declined merge_when_ready");
      expect(executed()).toBe(false);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "declined", actor: "user" });
      expect(yield* openMergeCards).toBe(0);
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a rejection whose card can't be ended isn't recorded either", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { store, thread, call, answer } = yield* setup();
      yield* sql`CREATE TRIGGER keep_card BEFORE DELETE ON pending_requests
        BEGIN SELECT RAISE(ABORT, 'invented failure'); END`;
      expect((yield* answer("deny").pipe(Effect.flip)).message).toContain("invented failure");
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "pending",
      });
      expect(yield* store.listRequests(thread.id)).toHaveLength(1);
      expect(call.pollUnsafe()).toBeUndefined();
      yield* sql`DROP TRIGGER keep_card`;
      yield* answer("deny");
      yield* Fiber.join(call);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "declined", actor: "user" });
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a person's rejection of Gram's card is written once", () =>
    Effect.gen(function* () {
      const { call, answer } = yield* setup();
      yield* countDeclines;
      yield* answer("deny");
      yield* Fiber.join(call);
      expect(yield* declinesWritten).toBe(1);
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

  for (const then of ["allow", "refuse"] as const) {
    const probe: { during: Effect.Effect<void> } = { during: Effect.void };
    it.effect(
      `the host's whole exchange keeps the pull request reserved until its outcome is recorded (${then})`,
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const seen: Array<string> = [];
          probe.during = Effect.gen(function* () {
            const [row] = yield* sql<{ kind: string; actor: string }>`SELECT kind, actor
              FROM pr_merge_decisions WHERE number = 7`;
            seen.push(`${row?.kind}/${row?.actor} ${yield* openMergeCards}`);
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
          const { store, call, answer } = yield* setup();
          yield* countDeclines;
          yield* answer("allow").pipe(Effect.provideService(ActingPerson, "member-2"));
          if (then === "allow") yield* answer("allow");
          yield* Fiber.join(call);
          // Asked first, and again once its card was answered: reserved both times.
          expect(seen).toEqual(["uncertain/pending 1", "uncertain/pending 1"]);
          expect(yield* openMergeCards).toBe(0);
          expect(yield* store.prMergeDecision(pr)).toMatchObject(
            then === "allow"
              ? { kind: "uncertain", actor: "pending" }
              : { kind: "declined", actor: "host" },
          );
          expect(yield* declinesWritten).toBe(then === "allow" ? 0 : 1);
        }).pipe(Effect.provide(gram.pipe(Layer.provide(probedHost(probe, then))))),
    );
  }

  it.effect("an exchange whose ending can't be recorded leaves the pull request reserved", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TRIGGER keep_exchange BEFORE DELETE ON pr_merge_requests
        WHEN OLD.request_id LIKE 'exchange:%'
        BEGIN SELECT RAISE(ABORT, 'invented failure'); END`;
      const { call, answer } = yield* setup();
      yield* answer("deny");
      yield* Fiber.join(call);
      expect(yield* openMergeCards).toBe(1);
    }).pipe(Effect.provide(gram.pipe(Layer.provide(hostThat("ask"))))),
  );

  it.effect(
    "a rejection while a merge of the pull request is launched says it may still land",
    () =>
      Effect.gen(function* () {
        const { store, call, answer } = yield* setup();
        yield* store.putMergeFence({
          key: "acme/app#main",
          moved: [],
          pending: { pr, threadId: ThreadId.make("launcher"), head: "h", at: 1 },
        });
        yield* answer("deny");
        expect(messageOf(yield* Fiber.join(call))).toContain(
          "acme/app#7 had already been launched",
        );
      }).pipe(Effect.provide(gram)),
  );

  it.effect("a rejection the host asks again after is kept, though a later answer allows it", () =>
    Effect.gen(function* () {
      const { store, thread, call, answer, executed } = yield* setup();
      yield* countDeclines;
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
      expect(yield* declinesWritten).toBe(1);
    }).pipe(Effect.provide(gram.pipe(Layer.provide(hostThat("askTwice"))))),
  );

  for (const then of ["ask", "refuse"] as const) {
    const secondAsked = Deferred.makeUnsafe<void>();
    const secondAnswer = Deferred.makeUnsafe<"ask" | "refuse">();
    it.effect(
      `a rejection on the host's card is never written again over a later arm (host then says ${then})`,
      () =>
        Effect.gen(function* () {
          const { store, call, answer } = yield* setup();
          yield* answer("deny").pipe(Effect.provideService(ActingPerson, "member-2"));
          // The host is deciding again; meanwhile someone arms the merge elsewhere.
          yield* Deferred.await(secondAsked);
          expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "declined" });
          yield* store.recordPrMergeDecision({ ...pr, kind: "armed", actor: "elsewhere" });
          yield* Deferred.succeed(secondAnswer, then);
          if (then === "ask") {
            yield* answer("allow").pipe(Effect.provideService(ActingPerson, "member-2"));
            yield* answer("allow");
          }
          yield* Fiber.join(call);
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: "armed",
            actor: "elsewhere",
          });
        }).pipe(
          Effect.provide(gram.pipe(Layer.provide(slowSecondHost(secondAsked, secondAnswer)))),
        ),
    );
  }
});

/** A running thread with an invented `merge_when_ready` on #7 whose handler does `handle`. */
/** Whether the never-answering host below has been asked. */
let asked = false;

const toolOn7 = (handle: (threadId: ThreadId) => Effect.Effect<unknown, never, ThreadRuntimes>) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const registry = yield* AppToolRegistry;
    yield* registry.register([
      defineAppTool({
        descriptor: { name: "merge_when_ready", class: "outward", description: "Merge #7." },
        input: Schema.Struct({}),
        decision: () => ({ action: "pr.merge", detail: { ...pr } }),
        mergeDecisionOf: (threadId) => ({ ...pr, owner: threadId }),
        handle: (threadId) =>
          handle(threadId).pipe(Effect.provideService(ThreadRuntimes, runtimes)),
      }),
    ]);
    const thread = yield* runtimes.create({
      projectRoot: "/work/invented",
      checkout: { kind: "main", path: "/work/invented" },
      model: { agent: "codex", model: "gpt-6.1-sol" },
    });
    yield* runtimes.send(thread.id, { text: "invented turn" });
    yield* waitFor("running", runtimes.status(thread.id).pipe(Effect.map((s) => s === "running")));
    const run = registry
      .forTransport(thread.id)
      .find((t) => t.descriptor.name === "merge_when_ready")!;
    return { runtimes, thread, run: run.run({}) };
  });

describe("a merge's reservation, past its own card", () => {
  const gram = makeRuntimeTestLayer();

  it.effect("a card the call's own handler raises for something else decides no merge", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { runtimes, thread, run } = yield* toolOn7((threadId) =>
        ThreadRuntimes.pipe(
          Effect.flatMap((rt) =>
            rt.requestApproval(threadId, "anyone", {
              toolName: "repository_setup",
              displayName: "repository setup",
              input: {},
              suggestions: [],
            }),
          ),
          Effect.orDie,
        ),
      );
      const call = yield* Effect.forkScoped(Effect.exit(run));
      const card = (name: string) =>
        waitFor(
          name,
          store
            .listRequests(thread.id)
            .pipe(
              Effect.map((all) =>
                all.find((r) => r.kind === "approval" && r.toolName.includes(name)),
              ),
            ),
        );
      const merge = yield* card("merge_when_ready");
      yield* runtimes.respond(thread.id, merge.id, {
        kind: "approval",
        decision: "allow",
        scope: "once",
      });
      const elsewhere = yield* card("repository_setup");
      expect(yield* openMergeCards).toBe(0);
      yield* runtimes.respond(thread.id, elsewhere.id, {
        kind: "approval",
        decision: "deny",
        scope: "once",
      });
      yield* Fiber.join(call);
      expect(yield* store.prMergeDecision(pr)).not.toMatchObject({ kind: "declined" });
    }).pipe(Effect.provide(gram)),
  );

  it.effect("a card that can't be stored releases its reservation, leaving it uncertain", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const sql = yield* SqlClient.SqlClient;
      const { run } = yield* toolOn7(() => Effect.void);
      yield* sql`CREATE TRIGGER refuse_card BEFORE INSERT ON pending_requests
        BEGIN SELECT RAISE(ABORT, 'invented failure'); END`;
      expect(Exit.isFailure(yield* Effect.exit(run))).toBe(true);
      expect(yield* openMergeCards).toBe(0);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "pending",
      });
    }).pipe(Effect.provide(gram)),
  );

  it.effect(
    "an exchange with the host cut off releases its reservation, leaving it uncertain",
    () =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { run } = yield* toolOn7(() => Effect.void);
        const call = yield* Effect.forkScoped(run);
        yield* waitFor(
          "the host asked",
          Effect.sync(() => asked || undefined),
        );
        expect(yield* openMergeCards).toBe(1);
        yield* Fiber.interrupt(call);
        expect(yield* openMergeCards).toBe(0);
        expect(yield* store.prMergeDecision(pr)).toMatchObject({
          kind: "uncertain",
          actor: "pending",
        });
      }).pipe(
        Effect.provide(
          gram.pipe(
            Layer.provide(
              Layer.succeed(DecisionHook)({
                enabled: Effect.succeed(true),
                decide: () =>
                  Effect.sync(() => void (asked = true)).pipe(Effect.andThen(Effect.never)),
              }),
            ),
          ),
        ),
      ),
  );
});
