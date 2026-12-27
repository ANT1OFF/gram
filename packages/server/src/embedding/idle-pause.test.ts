import { HostId, HostUnavailable, type Thread, ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { makeStopMarks } from "../host/stop-marks.ts";
import { makeSeatHolds } from "../orchestration/worker-packing.ts";
import { type IdleSpan, type ResumeTiming, SPAN_GAP_MS } from "./idle-measure.ts";
import {
  ASK_BACK_AFTER_MS,
  asksBack,
  type CandidateThread,
  hostPausesOn,
  makeFirstSeen,
  makeIdlePauser,
  type PauseCandidate,
  pauseCandidateOf,
} from "./idle-pause-live.ts";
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
  type PauseStreak,
  streakAfter,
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
  incarnation: "m-worker@1",
  hostPauses: true,
  span: eligible(T0),
  atWork: [{ worker: true }],
  reserved: false,
  marked: false,
  ...extra,
});

const at = T0 + PAUSE_AFTER_MS;
const streakSince = (since: number): PauseStreak => ({
  incarnation: "m-worker@1",
  since,
  last: at - MIN,
});

describe("pauseDecision", () => {
  it("pauses a dedicated worker's machine that passed every gate for ten minutes", () => {
    expect(pauseDecision(look(), streakSince(T0), at)).toEqual({ pause: true });
    expect(
      pauseDecision(look({ span: eligible(T0, ["scheduleWake"]) }), streakSince(T0), at),
    ).toEqual({ pause: true });
  });

  it.each<[string, Partial<PauseLook>, string]>([
    ["one whose host can't tell what runs detached on it", { hostPauses: false }, "oldHost"],
    [
      "one blocked",
      { span: { ...eligible(T0), state: "blocked", blockers: ["turn"] } },
      "notEligible",
    ],
    [
      "one waiting on its orchestrator too",
      { span: eligible(T0, ["ciReview", "orchestrator"]) },
      "trigger",
    ],
    ["one waiting on a person", { span: eligible(T0, ["user"]) }, "trigger"],
    [
      "a relayed one blocked",
      { kind: "relayed", span: { ...eligible(T0), state: "blocked", blockers: ["queued"] } },
      "notEligible",
    ],
    ["one with two workers", { atWork: [{ worker: true }, { worker: true }] }, "shared"],
    [
      "one whose worker was placed to share it",
      { atWork: [{ worker: true, shared: true }] },
      "shared",
    ],
    ["a plain thread's", { atWork: [{ worker: false }] }, "shared"],
    ["one a spawn is on its way to", { reserved: true }, "shared"],
    ["one wanted, stopping, owed a resume or moving", { marked: true }, "marked"],
    ["one with a wake due soon", { nextWakeAt: at + 5 * MIN }, "wakeSoon"],
    ["one asked lately", { againAt: at + 1 }, "askedLately"],
  ])("leaves up %s", (_name, extra, why) => {
    expect(pauseDecision(look(extra), streakSince(T0), at)).toEqual({ pause: false, why });
  });

  it("pauses a relayed machine whatever its worker waits on, as only this server keeps it up", () => {
    for (const trigger of ["orchestrator", "user", "ciReview", "unknown"] as const)
      expect(
        pauseDecision(
          look({ kind: "relayed", span: eligible(T0, [trigger]) }),
          streakSince(T0),
          at,
        ),
      ).toEqual({ pause: true });
  });

  it("leaves up one whose streak is under ten minutes, or that has none", () => {
    expect(pauseDecision(look(), streakSince(T0 + 1), at)).toEqual({
      pause: false,
      why: "tooSoon",
    });
    expect(pauseDecision(look(), undefined, at)).toEqual({ pause: false, why: "tooSoon" });
  });
});

/** The streak after one sample a minute from `from`, `looks` being each sample's look. */
const streakOver = (looks: ReadonlyArray<PauseLook>, from = T0) => {
  let streak: PauseStreak | undefined;
  looks.forEach((each, index) => {
    streak = streakAfter(streak, each, from + index * MIN);
  });
  return streak;
};

describe("streakAfter", () => {
  it("counts ten minutes from the first sample that passed every gate", () => {
    expect(streakOver(Array.from({ length: 11 }, () => look()))).toEqual({
      incarnation: "m-worker@1",
      since: T0,
      last: T0 + 10 * MIN,
    });
  });

  it("starts again once a gate fails, though the machine reads eligible throughout", () => {
    const asked = look({ span: eligible(T0, ["ciReview", "orchestrator"]) });
    const looks = [...Array.from({ length: 9 }, () => look()), asked, look()];
    const streak = streakOver(looks);
    expect(streak?.since).toBe(T0 + 10 * MIN);
    expect(pauseDecision(look(), streak, T0 + 10 * MIN).pause).toBe(false);
  });

  it("starts again on another run of the machine, or after a gap no sample vouches for", () => {
    const before: PauseStreak = { incarnation: "m-worker@1", since: T0, last: T0 + 9 * MIN };
    expect(streakAfter(before, look({ incarnation: "m-worker@2" }), T0 + 10 * MIN)?.since).toBe(
      T0 + 10 * MIN,
    );
    expect(streakAfter(before, look(), T0 + 9 * MIN + SPAN_GAP_MS + 1)?.since).toBe(
      T0 + 9 * MIN + SPAN_GAP_MS + 1,
    );
    expect(streakAfter(before, look(), T0 + 10 * MIN)?.since).toBe(T0);
  });
});

const threadOf = (id: string, spawnedBy?: Partial<NonNullable<Thread["spawnedBy"]>>) =>
  ({ id: ThreadId.make(id), ...(spawnedBy === undefined ? {} : { spawnedBy }) }) as Pick<
    Thread,
    "id" | "spawnedBy"
  >;
const MACHINE = { id: "m-worker", name: "worker-0123456789", owner: "person_ada", onlineSince: 5 };

const of = (threads: ReadonlyArray<CandidateThread>, firstQueued = (_item: string) => T0) =>
  pauseCandidateOf(MACHINE, "hosted", true, eligible(T0), threads, firstQueued, at);

describe("pauseCandidateOf", () => {
  it("says which of its threads are workers, and one placed to share the machine", () => {
    const candidate = of([
      { thread: threadOf("t1", {}), wakesAt: [], queued: [] },
      { thread: threadOf("t2"), wakesAt: [], queued: [] },
      {
        thread: threadOf("t3", { placement: { machine: MACHINE.name, packing: "shared" } }),
        wakesAt: [],
        queued: [],
      },
    ]);
    expect(candidate.atWork).toEqual([
      { worker: true, shared: false },
      { worker: false, shared: false },
      { worker: true, shared: true },
    ]);
    expect(pauseHeldOf(candidate)).toBe("shared");
  });

  it("reads its soonest wake, and its run of the machine", () => {
    const candidate = of([
      { thread: threadOf("t1", {}), wakesAt: [at + 30 * MIN, at + 5 * MIN], queued: [] },
    ]);
    expect(candidate.nextWakeAt).toBe(at + 5 * MIN);
    expect(candidate.incarnation).toBe("m-worker@5");
    expect(candidate.online).toBe(true);
    const { onlineSince: _away, ...away } = MACHINE;
    expect(pauseCandidateOf(away, "hosted", false, eligible(T0), [], () => T0, at)).toMatchObject({
      online: false,
      incarnation: "m-worker@away",
    });
    expect(pauseHeldOf(candidate)).toBe("wakeSoon");
  });

  it("says since when it is owed work: a wake past due, or a queued item since first seen", () => {
    expect(of([{ thread: threadOf("t1", {}), wakesAt: [], queued: [] }]).owedSince).toBeUndefined();
    const owed = of(
      [
        { thread: threadOf("t1", {}), wakesAt: [at - 3 * MIN], queued: [] },
        { thread: threadOf("t2", {}), wakesAt: [], queued: ["q1"] },
      ],
      (item) => (item === "q1" ? at - 5 * MIN : at),
    );
    expect(owed.owedSince).toBe(at - 5 * MIN);
    expect(owed.owing).toEqual(["t1", "t2"]);
  });
});

describe("what the sampler reads for a candidate", () => {
  it("counts a queued item from the first pass that saw it, and forgets one no pass sees", () => {
    const queued = makeFirstSeen();
    expect(queued.since("q1", T0)).toBe(T0);
    queued.endPass();
    expect(queued.since("q1", T0 + MIN)).toBe(T0);
    queued.endPass();
    queued.endPass();
    expect(queued.since("q1", T0 + 2 * MIN)).toBe(T0 + 2 * MIN);
  });

  it("reads whether the host connected now counts what runs detached on it", async () => {
    const remote = (features: ReadonlyArray<string> | undefined) => ({
      connection: () =>
        features === undefined
          ? Effect.fail(new HostUnavailable({ hostId: HostId.make(ID), message: "away" }))
          : Effect.succeed({ hello: { capabilities: [], features } } as never),
    });
    expect(await Effect.runPromise(hostPausesOn(remote(["stop-detached"]), ID))).toBe(true);
    expect(await Effect.runPromise(hostPausesOn(remote([]), ID))).toBe(false);
    expect(await Effect.runPromise(hostPausesOn(remote(undefined), ID))).toBe(false);
  });
});

const pauseHeldOf = (candidate: PauseCandidate) => {
  const decided = pauseDecision(
    {
      kind: candidate.kind,
      incarnation: candidate.incarnation,
      hostPauses: candidate.hostPauses,
      span: candidate.span,
      atWork: candidate.atWork,
      reserved: false,
      marked: false,
      nextWakeAt: candidate.nextWakeAt,
    },
    { incarnation: candidate.incarnation, since: T0, last: at },
    at,
  );
  return decided.pause ? undefined : decided.why;
};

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
const world = (answers: PauseAnswer[] = [], via?: string) => {
  let now = T0;
  let online = true;
  const stops = makeStopMarks(() => now);
  let pauses: ReadonlyArray<PauseRecord> = [];
  const asked: string[] = [];
  const askedBack: string[] = [];
  const tookBack: string[] = [];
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
            ...(via === undefined ? { owner: "person_ada" } : { via }),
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
    askRelayed: (machine) =>
      Effect.sync(() => {
        asked.push(`${machine.name} via ${machine.via} as ${machine.account}`);
        return answers.shift() ?? { kind: "accepted" };
      }),
    stayed: (id) => Effect.sync(() => void tookBack.push(id)),
    askBack: (id, owing) => Effect.sync(() => void askedBack.push(`${id} ${owing.join(",")}`)),
    now: () => now,
  });
  const candidate = (extra: Partial<PauseCandidate> = {}): PauseCandidate => ({
    id: ID,
    name: NAME,
    ...(via === undefined
      ? { owner: "person_ada", kind: "hosted" }
      : { owner: undefined, kind: "relayed", via, viaAccount: "acct_12345678" }),
    online,
    incarnation: `${ID}@1`,
    hostPauses: true,
    span: eligible(T0),
    atWork: [{ worker: true }],
    nextWakeAt: undefined,
    owedSince: undefined,
    owing: [],
    ...extra,
  });
  /** One sample a minute for `minutes`, ending at the last: `extra` is each sample's candidate. */
  const sampled = (minutes: number, extra: Partial<PauseCandidate> = {}) =>
    Effect.gen(function* () {
      for (let minute = 0; minute <= minutes; minute += 1) {
        if (minute > 0) now += MIN;
        yield* pauser.consider([candidate(extra)]);
      }
    });
  return {
    pauser,
    stops,
    asked,
    askedBack,
    tookBack,
    candidate,
    sampled,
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

/** Asks the synthetic worker paused, after ten minutes of samples, and sees it go away. */
const pausedAway = async (w: ReturnType<typeof world>) => {
  await Effect.runPromise(w.sampled(10));
  w.away();
  await Effect.runPromise(w.pauser.follow);
};

describe("the idle pauser, with a synthetic worker", () => {
  it("asks after ten minutes of samples, once, however long its pause stays open", async () => {
    const w = world();
    await Effect.runPromise(w.sampled(9));
    expect(w.asked).toEqual([]);
    await Effect.runPromise(w.sampled(1));
    expect(w.asked).toEqual([NAME]);
    // Still open, and eligible long past the time a pause is asked again: no second ask of it.
    await Effect.runPromise(w.sampled(PAUSE_AGAIN_MS / MIN + 10));
    expect(w.asked).toEqual([NAME]);
  });

  it("asks nothing of a machine that is offline, however long it reads eligible", async () => {
    const w = world();
    await Effect.runPromise(w.sampled(20, { online: false }));
    expect(w.asked).toEqual([]);
  });

  it("asks nothing of a machine a spawn is on its way to", async () => {
    const w = world();
    const holds = makeSeatHolds(() => w.now());
    holds.hold(NAME, "seat-2", 60 * MIN);
    await Effect.runPromise(w.sampled(20));
    expect(w.asked).toEqual([]);
    holds.release(NAME, "seat-2");
  });

  it("asks nothing of a machine being stopped, and counts its ten minutes from when it isn't", async () => {
    const w = world();
    w.stops.stopped(HostId.make(ID), []);
    await Effect.runPromise(w.sampled(15));
    expect(w.asked).toEqual([]);
    await Effect.runPromise(w.sampled(5));
    expect(w.asked).toEqual([NAME]);
  });

  it("asks nothing of a machine a session waits on", async () => {
    const w = world();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const wanted = yield* Deferred.make<void>();
          yield* Effect.forkScoped(w.stops.wanting(HostId.make(ID), Deferred.await(wanted)));
          yield* Effect.yieldNow;
          yield* w.sampled(15);
          yield* Deferred.succeed(wanted, undefined);
        }),
      ),
    );
    expect(w.asked).toEqual([]);
  });

  it("follows a pause away, and closes it once its machine is back", async () => {
    const w = world();
    await pausedAway(w);
    expect(w.pauses()).toEqual([
      expect.objectContaining({ machine: NAME, answer: "accepted", pausedAt: w.now() }),
    ]);
    w.redial(true);
    w.advance(MIN);
    await Effect.runPromise(w.pauser.follow);
    expect(w.pauses()[0]).toMatchObject({ backAt: w.now() });
  });

  it("takes no dropped connection for a pause: only one away after its handshake readied it", async () => {
    const w = world();
    await Effect.runPromise(w.sampled(10));
    w.redial(false);
    await Effect.runPromise(w.pauser.follow);
    w.redial(true);
    expect(w.pauses()[0]?.pausedAt).toBeUndefined();
    w.advance(PAUSE_SETTLE_MS);
    await Effect.runPromise(w.pauser.follow);
    expect(w.pauses()[0]).toMatchObject({ answer: "accepted", keptAt: w.now() });
  });

  it("counts a pause its flush kept the machine for, and asks again only after ten more minutes", async () => {
    const w = world();
    await Effect.runPromise(w.sampled(10));
    w.advance(PAUSE_SETTLE_MS);
    await Effect.runPromise(w.pauser.follow);
    expect(w.pauses()[0]).toMatchObject({ answer: "accepted", keptAt: w.now() });
    await Effect.runPromise(w.sampled(9));
    expect(w.asked).toHaveLength(1);
    await Effect.runPromise(w.sampled(1));
    expect(w.asked).toHaveLength(2);
  });

  it("records a refusal, and stops asking for an hour once the provider pauses none", async () => {
    const w = world([{ kind: "refused", code: "released" }, { kind: "notOffered" }]);
    await Effect.runPromise(w.sampled(10));
    await Effect.runPromise(w.sampled(10));
    expect(w.asked).toHaveLength(2);
    await Effect.runPromise(w.sampled(30));
    expect(w.asked).toHaveLength(2);
    w.advance(PAUSE_NOT_OFFERED_MS);
    await Effect.runPromise(w.sampled(10));
    expect(w.asked).toHaveLength(3);
    expect(w.pauses().map((each) => [each.answer, each.code])).toEqual([
      ["refused", "released"],
      ["notOffered", undefined],
      ["accepted", undefined],
    ]);
  });

  it("asks a paused machine back for work owed it, and calls its wake lost if nothing wants it", async () => {
    const w = world();
    await pausedAway(w);
    const owing = [ThreadId.make("t1")];
    const owedSince = w.now();
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince, owing })]));
    expect(w.askedBack).toEqual([]);
    w.advance(ASK_BACK_AFTER_MS);
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince, owing })]));
    expect(w.askedBack).toEqual([`${ID} t1`]);
    w.advance(LOST_WAKE_MS - ASK_BACK_AFTER_MS - 1);
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince, owing })]));
    expect(w.pauses()[0]?.lost).toBeUndefined();
    w.advance(1);
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince, owing })]));
    expect(w.pauses()[0]?.lost).toBe("unasked");
  });

  it("asks a machine back for work owed it whatever its pause's record says, or with none", async () => {
    const owing = [ThreadId.make("t1")];
    // Its pause answered as failed, as when the answer was lost after the provider took it.
    const lost = world([{ kind: "failed" }]);
    await pausedAway(lost);
    expect(lost.pauses()[0]?.answer).toBe("failed");
    // Its pause's wake given up on, and the machine still away.
    const abandoned = world();
    await pausedAway(abandoned);
    await Effect.runPromise(abandoned.pauser.woke(ID, timing(abandoned.now(), "abandoned")));
    for (const w of [lost, abandoned]) {
      const owedSince = w.now() - ASK_BACK_AFTER_MS;
      await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince, owing })]));
      expect(w.askedBack).toEqual([`${ID} t1`]);
    }
  });

  it("asks back no machine that is there, relayed, wanted, or owed too shortly", async () => {
    const owing = [ThreadId.make("t1")];
    const w = world();
    const owedSince = w.now() - ASK_BACK_AFTER_MS;
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince, owing })]));
    w.away();
    await Effect.runPromise(
      w.pauser.consider([
        w.candidate({ owedSince, owing, kind: "relayed" }),
        w.candidate({ owedSince: w.now(), owing }),
      ]),
    );
    expect(w.askedBack).toEqual([]);
    expect(asksBack(w.candidate({ owedSince, owing }), true, w.now())).toBe(false);
    expect(asksBack(w.candidate({ owedSince, owing }), false, w.now())).toBe(true);
  });

  it("asks a relayed machine's own server, and holds off only the server that pauses none", async () => {
    const w = world([{ kind: "notOffered" }], "https://a.test");
    await Effect.runPromise(w.sampled(10, { span: eligible(T0, ["orchestrator"]) }));
    expect(w.asked).toEqual([`${NAME} via https://a.test as acct_12345678`]);
    await Effect.runPromise(w.sampled(20));
    expect(w.asked).toHaveLength(1);
    await Effect.runPromise(w.sampled(11, { via: "https://b.test" }));
    expect(w.asked.at(-1)).toContain("https://b.test");
  });

  it("asks a relayed machine back for work owed it only once it paused it", async () => {
    const owing = [ThreadId.make("t1")];
    const w = world([], "https://a.test");
    await pausedAway(w);
    const owedSince = w.now() - ASK_BACK_AFTER_MS;
    await Effect.runPromise(w.pauser.consider([w.candidate({ owedSince, owing })]));
    expect(w.askedBack).toEqual([`${ID} t1`]);
    expect(asksBack(w.candidate({ owedSince, owing }), false, w.now())).toBe(false);
  });

  it("gives a relayed machine its work again when its accepted pause never took it away", async () => {
    for (const [via, back] of [
      ["https://a.test", [ID]],
      [undefined, []],
    ] as const) {
      const w = world([], via);
      await Effect.runPromise(w.sampled(10));
      w.advance(PAUSE_SETTLE_MS);
      await Effect.runPromise(w.pauser.follow);
      await Effect.runPromise(w.pauser.follow);
      expect(w.tookBack).toEqual(back);
    }
  });

  it("takes a wake wanted while its machine was stopping as the pause's own", async () => {
    const w = world();
    await Effect.runPromise(w.sampled(10));
    const wantedAt = w.now() + 5_000;
    w.advance(30_000);
    w.away();
    await Effect.runPromise(w.pauser.follow);
    w.redial(true);
    w.advance(MIN);
    await Effect.runPromise(w.pauser.follow);
    await Effect.runPromise(w.pauser.woke(ID, timing(wantedAt)));
    expect(w.pauses()[0]).toMatchObject({ wake: { wakeAt: wantedAt, outcome: "turn" } });
  });

  it("takes its wake, with what its resume couldn't put back; an abandoned one is lost", async () => {
    for (const outcome of ["turn", "abandoned"] as const) {
      const w = world();
      await pausedAway(w);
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
