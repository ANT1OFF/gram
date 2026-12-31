// A computer that takes requests from any thread that works for its person: workers, and threads a
// report or a wake began, with whatever others wrote there before. Only who writes in the turn counts.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { hasGit } from "../git/test-repo.ts";
import { settle, spawn } from "../orchestration/test-harness.ts";
import { SqlClient } from "../platform/unstable.ts";
import { TurnAnswers } from "../runtime/turn-answers.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ActingPerson } from "../embedding/person.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer } from "../runtime/test-harness.ts";
import { DEVICE_APP } from "./app-tool.ts";
import {
  ADA,
  BO,
  deviceKey,
  fakeDevice,
  grantFor,
  idle,
  NUMBERS,
  RAN,
  sentCount,
  setup,
} from "./device-tools.testing.ts";
import { footer, HERS, inServer, news, place, type Place, writes } from "./digest-place.testing.ts";
import { DEVICE_RUN } from "./tools.ts";

const RUN = { folder: "site", command: "npm test", reason: "check" };
const LENT = { apps: [NUMBERS], standing: true, anyThread: true, waits: true };
type Answers = Parameters<typeof fakeDevice>[2];

const mac = (answers: Answers = {}, owner = ADA) => {
  const key = deviceKey();
  return { key, ...fakeDevice(key, owner, answers, ["read", "exec"], LENT) };
};

/** A thread of Ada's in a turn that a wake began. */
const woken = (
  macs: ReadonlyArray<ReturnType<typeof mac>>,
  thread: Parameters<typeof setup>[1] = {},
) =>
  Effect.gen(function* () {
    const w = yield* setup(
      macs.map(({ device }) => device),
      thread,
    );
    yield* w.runtimes.sendNotice(w.thread.id, "wake:1", { text: "It is time.", wordsFrom: [] });
    yield* sentCount(w.session, 2);
    return { ...w, run: (more = {}) => w.session.callTool(DEVICE_RUN, { ...RUN, ...more }) };
  });
type Woken = Effect.Success<ReturnType<typeof woken>>;

const patched = (w: Woken, set: string, value: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`UPDATE threads SET thread_json = json_set(thread_json, ${set}, ${value}) WHERE id = ${w.thread.id}`,
  );

describe("a computer that takes requests from any thread of its person's", () => {
  it.effect.each([
    ["a worker", { spawnedBy: { threadId: "t-orchestrator" as ThreadId, feature: "site" } }],
    ["a thread a wake began", {}],
  ] as const)("is asked by %s, with no grant and in no hurry", ([, thread]) =>
    Effect.gen(function* () {
      const hers = mac();
      const w = yield* woken([hers], thread);
      expect(yield* w.run({ timeoutSeconds: 600 })).toMatchObject({ exitCode: 0 });
      expect(hers.asked[0]?.payload).toMatchObject({
        standing: true,
        actor: { id: ADA.id },
        timeoutMs: 600_000,
      });
      expect(hers.asked[0]?.payload).not.toHaveProperty("grant");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is told that others wrote in the thread before, and is asked all the same", () =>
    Effect.gen(function* () {
      const hers = mac();
      const w = yield* woken([hers]);
      yield* w.store.addThreadWords(w.thread.id, { people: [BO.id, undefined] });
      expect(yield* w.run()).toMatchObject({ exitCode: 0 });
      expect(hers.asked[0]?.payload).toMatchObject({
        standing: true,
        othersWrote: true,
        anotherPerson: true,
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("goes on with a command as a report nobody vouches for joins the turn", () =>
    Effect.gen(function* () {
      const goesOn = Deferred.makeUnsafe<void>();
      const hers = mac({
        exec: Stream.concat(
          Stream.fromIterable(RAN.slice(0, 2)),
          Stream.unwrap(Effect.as(Deferred.await(goesOn), Stream.fromIterable(RAN.slice(2)))),
        ),
      });
      const w = yield* woken([hers]);
      const running = yield* w.run().pipe(Effect.forkScoped);
      while (hers.asked.length === 0) yield* Effect.sleep("5 millis");
      yield* w.runtimes.sendNotice(w.thread.id, "report", { text: "A report." });
      yield* Effect.sleep("50 millis");
      yield* Deferred.succeed(goesOn, undefined);
      expect(yield* Fiber.join(running)).toMatchObject({ exitCode: 0 });
      expect(hers.asked.map(({ call }) => call)).toEqual(["exec"]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("stops a command as another person writes in the turn, until the next one", () =>
    Effect.gen(function* () {
      const hers = mac({
        exec: Stream.concat(Stream.fromIterable(RAN.slice(0, 2)), Stream.never),
      });
      const w = yield* woken([hers]);
      const running = yield* w.run().pipe(Effect.forkScoped);
      while (hers.asked.length === 0) yield* Effect.sleep("5 millis");
      yield* w.as(BO.id).steer();
      expect(yield* Fiber.join(running)).toMatchObject({ refused: "turn-changed" });
      expect(hers.asked.map(({ call }) => call)).toEqual(["exec", "cancel"]);
      expect(yield* w.run()).toMatchObject({
        why: "other-input",
        message: expect.stringContaining("Another person wrote or answered something in this turn"),
      });
      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      yield* w.runtimes.sendNotice(w.thread.id, "wake:2", { text: "Again.", wordsFrom: [] });
      yield* w.run().pipe(Effect.timeoutOption("100 millis"));
      expect(hers.asked.filter(({ call }) => call === "exec")).toHaveLength(2);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.effect("isn't asked in a turn where nobody known answered a card", () =>
    Effect.gen(function* () {
      const hers = mac();
      const w = yield* woken([hers]);
      const turn = yield* w.store.lastTurn(w.thread.id);
      (yield* TurnAnswers).note(turn!.id, undefined);
      expect(yield* w.run()).toMatchObject({ refused: "no-device-turn", why: "untold" });
      expect(hers.asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is asked with the grant of the person's message where there is one", () =>
    Effect.gen(function* () {
      const [hers, second] = [mac(), mac()];
      const w = yield* setup([hers.device, second.device]);
      const grant = grantFor(second.key, w.thread.id);
      yield* w.as(ADA.id).send(grant);
      yield* sentCount(w.session, 2);
      yield* w.session.callTool(DEVICE_RUN, RUN);
      expect(hers.asked).toEqual([]);
      expect(second.asked[0]?.payload).toMatchObject({ grant, standing: true });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect.each([
    ["not kept from a turn, where it lends no app", [], false],
    ["kept from one that may open an app", [NUMBERS], true],
  ] as const)("has news %s", ([, apps, kept]) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA, {}, ["read", "exec"], { ...LENT, apps });
      const w = yield* setup([device]);
      yield* w.as(ADA.id).send(grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      expect(yield* w.turns.keepsNewsOut(w.thread.id)).toBe(kept);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is asked about an app only with a grant, as ever", () =>
    Effect.gen(function* () {
      const hers = mac();
      const w = yield* woken([hers]);
      expect(yield* w.session.callTool(DEVICE_APP, { step: "open", app: "Numbers" })).toMatchObject(
        { refused: "no-device-turn" },
      );
      expect(hers.asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect.each([
    ["it is another's", () => [mac({}, BO)], () => Effect.void],
    ["the person has two", () => [mac(), mac()], () => Effect.void],
    [
      "the thread runs from a profile and may hold others' words",
      () => [mac()],
      (w: Woken) =>
        Effect.andThen(
          patched(w, "$.profile", "nightly"),
          w.store.addThreadWords(w.thread.id, { people: [undefined] }),
        ),
    ],
  ] as const)("isn't asked where %s", ([, macs, happens]) =>
    Effect.gen(function* () {
      const theirs = macs();
      const w = yield* woken(theirs);
      yield* happens(w);
      expect(yield* w.run()).toMatchObject({ refused: "no-device-turn" });
      for (const { asked } of theirs) expect(asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

/** Ada's and Bo's orchestrator, which nobody started. */
const shared = <A, E, R>(body: (w: Place) => Effect.Effect<A, E, R>) =>
  inServer(
    (world) =>
      Effect.gen(function* () {
        const w = yield* place(world, HERS, LENT);
        yield* (yield* SqlClient.SqlClient)`UPDATE threads
        SET thread_json = json_remove(thread_json, '$.startedBy') WHERE id = ${w.thread.id}`;
        expect(yield* w.store.getThread(w.thread.id)).not.toHaveProperty("startedBy");
        return yield* body(w);
      }) as Effect.Effect<A, E, never>,
  );
const personIn = (w: Place, thread: ThreadId) =>
  Effect.map(w.turns.standing(thread), ({ turn }) => turn?.person);

describe.skipIf(!hasGit)("an orchestrator that Ada started", () => {
  it.effect("has a worker work for nobody, once another wrote in the turn that started it", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, HERS, LENT);
        yield* writes(w, ADA.id);
        yield* TestClock.adjust("1 second");
        const hers = yield* spawn(w.session, { feature: "billing", title: "Billing" });
        expect(yield* personIn(w, hers.thread.id)).toBe(ADA.id);
        yield* settle;
        yield* w.over;
        yield* writes(w, BO.id);
        yield* TestClock.adjust("1 second");
        const his = yield* spawn(w.session, { feature: "search", title: "Search" });
        expect(yield* personIn(w, his.thread.id)).toBeUndefined();
      }),
    ),
  );
});

describe.skipIf(!hasGit)("an orchestrator that two people share", () => {
  it.effect("works for whoever wrote last, also in the turn a digest begins or joins", () =>
    shared((w) =>
      Effect.gen(function* () {
        yield* writes(w, ADA.id);
        expect(yield* personIn(w, w.thread.id)).toBe(ADA.id);
        yield* w.digest(footer(w, BO.id));
        expect(yield* personIn(w, w.thread.id)).toBe(ADA.id);
        yield* w.over;
        yield* w.digest(news(w));
        expect(yield* personIn(w, w.thread.id)).toBe(ADA.id);
        yield* w.over;
        yield* writes(w, BO.id);
        expect(yield* personIn(w, w.thread.id)).toBeUndefined();
        yield* w.over;
        yield* w.digest(news(w));
        expect(yield* personIn(w, w.thread.id)).toBeUndefined();
      }),
    ),
  );

  it.effect("has its workers work for whoever had written when it started them", () =>
    shared((w) =>
      Effect.gen(function* () {
        yield* writes(w, ADA.id);
        yield* TestClock.adjust("1 second");
        const hers = yield* spawn(w.session, { feature: "billing", title: "Billing" });
        yield* settle;
        yield* w.over;
        yield* TestClock.adjust("1 second");
        yield* writes(w, BO.id);
        yield* TestClock.adjust("1 second");
        const his = yield* spawn(w.session, { feature: "search", title: "Search" });
        expect(yield* personIn(w, hers.thread.id)).toBe(ADA.id);
        expect(yield* personIn(w, his.thread.id)).toBeUndefined();
      }),
    ),
  );

  it.effect("has a worker work for nobody, once two wrote in the turn that started it", () =>
    shared((w) =>
      Effect.gen(function* () {
        const spawned = (feature: string) =>
          Effect.map(spawn(w.session, { feature, title: feature }), ({ thread }) => thread.id);
        const runtimes = yield* ThreadRuntimes;
        const joins = (person: string) =>
          runtimes
            .steer(w.thread.id, { text: "thanks" }, { keep: true })
            .pipe(Effect.provideService(ActingPerson, person));
        yield* writes(w, BO.id);
        yield* TestClock.adjust("1 second");
        yield* joins(ADA.id);
        yield* TestClock.adjust("1 second");
        expect(yield* personIn(w, yield* spawned("billing"))).toBeUndefined();
        yield* settle;
        yield* w.over;
        yield* writes(w, ADA.id);
        yield* TestClock.adjust("1 second");
        const hers = yield* spawned("search");
        yield* TestClock.adjust("1 second");
        yield* joins(BO.id);
        expect(yield* personIn(w, hers)).toBe(ADA.id);
      }),
    ),
  );

  it.effect("has a worker it only took on work for nobody known", () =>
    shared((w) =>
      Effect.gen(function* () {
        yield* writes(w, ADA.id);
        yield* TestClock.adjust("1 second");
        const { thread } = yield* spawn(w.session, { feature: "billing", title: "Billing" });
        const [brief] = yield* w.store.firstMessages(thread.id, 1);
        yield* (yield* SqlClient.SqlClient)`UPDATE messages
          SET message = json_remove(message, '$.metadata.ownWords') WHERE id = ${brief!.id}`;
        expect(yield* personIn(w, thread.id)).toBeUndefined();
      }),
    ),
  );
});
