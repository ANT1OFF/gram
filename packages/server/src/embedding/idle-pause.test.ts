import { HostId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { describe, expect, it } from "vitest";
import { makeStopMarks } from "../host/stop-marks.ts";
import type { IdleSpan, ResumeTiming } from "./idle-measure.ts";
import { makeIdlePauser, type PauseCandidate } from "./idle-pause-live.ts";
import {
  LOST_WAKE_MS,
  PAUSE_AFTER_MS,
  PAUSE_AGAIN_MS,
  PAUSE_NOT_OFFERED_MS,
  PAUSE_SETTLE_MS,
  type PauseAnswer,
  pauseAnswerOf,
  pauseDecision,
  type PauseLook,
  type PauseRecord,
  summarizePauses,
} from "./idle-pause.ts";
import { makeOnDemandHosts } from "./on-demand.ts";

const T0 = 1_800_000_000_000;
const MIN = 60_000;

const eligible = (since: number, triggers: IdleSpan["triggers"] = ["ciReview"]): IdleSpan => ({
  machine: "worker-0123456789",
  kind: "hosted",
  state: "eligible",
  blockers: [],
  triggers,
  from: since,
  to: since + MIN,
  eligibleSince: since,
});

const look = (extra: Partial<PauseLook> = {}): PauseLook => ({
  kind: "hosted",
  span: eligible(T0),
  atWork: [{ worker: true }],
  reserved: false,
  marked: false,
  ...extra,
});

const at = T0 + PAUSE_AFTER_MS;

describe("pauseDecision", () => {
  it("pauses a dedicated worker's machine eligible for ten minutes, waiting on CI or a wake", () => {
    expect(pauseDecision(look(), at)).toEqual({ pause: true });
    expect(pauseDecision(look({ span: eligible(T0, ["scheduleWake"]) }), at)).toEqual({
      pause: true,
    });
  });

  it.each<[string, Partial<PauseLook>, number, string]>([
    ["a relayed machine", { kind: "relayed" }, at, "relayed"],
    [
      "one blocked",
      { span: { ...eligible(T0), state: "blocked", blockers: ["turn"] } },
      at,
      "notEligible",
    ],
    [
      "one waiting on its orchestrator too",
      { span: eligible(T0, ["ciReview", "orchestrator"]) },
      at,
      "trigger",
    ],
    ["one waiting on a person", { span: eligible(T0, ["user"]) }, at, "trigger"],
    ["one eligible under ten minutes", {}, at - 1, "tooSoon"],
    ["one with two workers", { atWork: [{ worker: true }, { worker: true }] }, at, "shared"],
    ["a plain thread's", { atWork: [{ worker: false }] }, at, "shared"],
    ["one a spawn is on its way to", { reserved: true }, at, "shared"],
    ["one wanted, stopping, owed a resume or moving", { marked: true }, at, "marked"],
    ["one with a wake due soon", { nextWakeAt: at + 5 * MIN }, at, "wakeSoon"],
    ["one asked lately", { againAt: at + 1 }, at, "askedLately"],
  ])("leaves up %s", (_name, extra, now, why) => {
    expect(pauseDecision(look(extra), now)).toEqual({ pause: false, why });
  });
});

describe("pauseAnswerOf", () => {
  it("reads the provider's answer", () => {
    expect(pauseAnswerOf(202, { pausing: true })).toEqual({ kind: "accepted" });
    expect(pauseAnswerOf(404, { code: "not_offered" })).toEqual({ kind: "notOffered" });
    expect(pauseAnswerOf(404, undefined)).toEqual({ kind: "notOffered" });
    expect(pauseAnswerOf(404, { code: "not_found" })).toEqual({ kind: "notOffered" });
    expect(pauseAnswerOf(404, { code: "no_machine" })).toEqual({
      kind: "refused",
      code: "no_machine",
    });
    expect(pauseAnswerOf(409, { code: "released" })).toEqual({ kind: "refused", code: "released" });
    expect(pauseAnswerOf(503, { code: "busy" })).toEqual({ kind: "failed" });
    expect(pauseAnswerOf(429, {})).toEqual({ kind: "failed" });
  });
});

const NAME = "worker-0123456789";
const ID = "m-worker";

/** A synthetic worker machine, its stop marks, a provider that answers each pause as told. */
const world = (answers: PauseAnswer[] = []) => {
  let now = at;
  let online = true;
  const stops = makeStopMarks(() => now);
  let pauses: ReadonlyArray<PauseRecord> = [];
  const asked: string[] = [];
  const pauser = makeIdlePauser({
    hosts: makeOnDemandHosts({ url: "http://provider.test" }),
    remote: {
      stops,
      moves: { said: () => undefined, of: () => undefined },
      list: () =>
        [
          {
            id: ID,
            name: NAME,
            owner: "person_ada",
            onDemand: "worker",
            ...(online ? { onlineSince: T0 - MIN } : {}),
          },
        ] as never,
    },
    store: {
      get: () => pauses,
      set: (next) => Effect.sync(() => void (pauses = next)),
    },
    ask: (_hosts, machine) =>
      Effect.sync(() => {
        asked.push(machine.name);
        return answers.shift() ?? { kind: "accepted" };
      }),
    now: () => now,
  });
  const candidate = (extra: Partial<PauseCandidate> = {}): PauseCandidate => ({
    id: ID,
    name: NAME,
    owner: "person_ada",
    kind: "hosted",
    online,
    span: eligible(T0),
    atWork: [{ worker: true }],
    nextWakeAt: undefined,
    owedSince: undefined,
    ...extra,
  });
  return {
    pauser,
    stops,
    asked,
    candidate,
    pauses: () => pauses,
    advance: (ms: number) => (now += ms),
    now: () => now,
    redial: (up: boolean) => (online = up),
    away: () => {
      stops.stopped(HostId.make(ID), []);
      online = false;
    },
  };
};

const timing = (wakeAt: number, outcome: ResumeTiming["outcome"] = "turn"): ResumeTiming => ({
  machine: NAME,
  kind: "hosted",
  wakeAt,
  onlineAt: wakeAt + 20_000,
  readyAt: wakeAt + 21_000,
  ...(outcome === "turn" ? { firstTurnAt: wakeAt + 25_000 } : {}),
  outcome,
});

describe("the idle pauser, with a synthetic worker", () => {
  it("asks once for a machine whatever the samples in between, and follows it away", async () => {
    const w = world();
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    w.advance(MIN);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    expect(w.asked).toEqual([NAME]);
    w.away();
    await Effect.runPromise(w.pauser.follow);
    expect(w.pauses()).toEqual([
      expect.objectContaining({ machine: NAME, answer: "accepted", pausedAt: w.now() }),
    ]);
    // Away and paused: nothing more is asked of it.
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    expect(w.asked).toEqual([NAME]);
  });

  it("asks nothing of a machine a session wants, or one being stopped", async () => {
    const w = world();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const wanted = yield* Deferred.make<void>();
          const fiber = yield* Effect.forkScoped(
            w.stops.wanting(HostId.make(ID), Deferred.await(wanted)),
          );
          yield* Effect.yieldNow;
          yield* w.pauser.consider([w.candidate()]);
          yield* Deferred.succeed(wanted, undefined);
          yield* Fiber.join(fiber);
        }),
      ),
    );
    expect(w.asked).toEqual([]);
    w.stops.stopped(HostId.make(ID), []);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    expect(w.asked).toEqual([]);
  });

  it("takes no dropped connection for a pause: only one away after its handshake readied it", async () => {
    const w = world();
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    w.redial(false);
    await Effect.runPromise(w.pauser.follow);
    w.redial(true);
    expect(w.pauses()[0]?.pausedAt).toBeUndefined();
    w.advance(PAUSE_SETTLE_MS);
    await Effect.runPromise(w.pauser.follow);
    expect(w.pauses()[0]).toMatchObject({ answer: "accepted", keptAt: w.now() });
  });

  it("counts a pause its flush kept the machine for, and asks again only later", async () => {
    const w = world();
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    w.advance(PAUSE_SETTLE_MS);
    await Effect.runPromise(w.pauser.follow);
    expect(w.pauses()[0]).toMatchObject({ answer: "accepted", keptAt: w.now() });
    expect(w.pauses()[0]?.pausedAt).toBeUndefined();
    w.advance(PAUSE_AGAIN_MS - PAUSE_SETTLE_MS - 1);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    expect(w.asked).toHaveLength(1);
    w.advance(1);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    expect(w.asked).toHaveLength(2);
  });

  it("records a refusal, and stops asking for an hour once the provider pauses none", async () => {
    const w = world([{ kind: "refused", code: "released" }, { kind: "notOffered" }]);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    w.advance(PAUSE_AGAIN_MS);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    w.advance(PAUSE_AGAIN_MS);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    expect(w.asked).toHaveLength(2);
    w.advance(PAUSE_NOT_OFFERED_MS);
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    expect(w.asked).toHaveLength(3);
    expect(w.pauses().map((each) => [each.answer, each.code])).toEqual([
      ["refused", "released"],
      ["notOffered", undefined],
      ["accepted", undefined],
    ]);
  });

  it("calls a wake lost when work waits on the paused machine and no one asks it back", async () => {
    const w = world();
    await Effect.runPromise(w.pauser.consider([w.candidate()]));
    w.away();
    await Effect.runPromise(w.pauser.follow);
    const owedSince = w.now();
    w.advance(LOST_WAKE_MS - 1);
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince })]));
    expect(w.pauses()[0]?.lost).toBeUndefined();
    w.advance(1);
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince })]));
    expect(w.pauses()[0]?.lost).toBe("unasked");
  });

  it("takes its wake, with what its resume couldn't put back; an abandoned one is lost", async () => {
    for (const outcome of ["turn", "abandoned"] as const) {
      const w = world();
      await Effect.runPromise(w.pauser.consider([w.candidate()]));
      w.away();
      await Effect.runPromise(w.pauser.follow);
      w.stops.block(HostId.make(ID), "thread_1" as never, "Its folder wasn't there.");
      w.advance(30 * MIN);
      await Effect.runPromise(w.pauser.woke(ID, timing(w.now(), outcome)));
      expect(w.pauses()[0]).toMatchObject({
        wake: { outcome },
        restoreErrors: 1,
        ...(outcome === "abandoned" ? { lost: "abandoned" } : {}),
      });
      if (outcome === "turn") expect(w.pauses()[0]?.lost).toBeUndefined();
    }
  });
});

describe("summarizePauses", () => {
  it("says what the pauses came to, and the woken machines' ready-to-first-turn", () => {
    const pauses: PauseRecord[] = [
      {
        machine: "a",
        askedAt: T0,
        answer: "accepted",
        pausedAt: T0 + MIN,
        wake: timing(T0 + 31 * MIN),
      },
      { machine: "b", askedAt: T0, answer: "accepted", keptAt: T0 + 15 * MIN },
      { machine: "c", askedAt: T0, answer: "refused", code: "released" },
      {
        machine: "d",
        askedAt: T0,
        answer: "accepted",
        pausedAt: T0,
        wake: timing(T0 + 10 * MIN, "abandoned"),
        lost: "abandoned",
        restoreErrors: 2,
      },
      {
        machine: "e",
        askedAt: T0 + 49 * MIN,
        answer: "accepted",
        pausedAt: T0 + 50 * MIN,
        wake: timing(T0 + 55 * MIN, "noWork"),
      },
    ];
    expect(summarizePauses(pauses, T0, T0 + 60 * MIN)).toMatchObject({
      asked: 5,
      accepted: 4,
      refused: { released: 1 },
      paused: 3,
      noWorkWakes: 1,
      kept: 1,
      pausedMinutes: 45,
      wakes: 3,
      lostWakes: 1,
      restoreErrors: 2,
      resume: { total: { count: 1, p50Ms: 25_000 }, session: { count: 1, p50Ms: 4_000 } },
    });
  });
});
