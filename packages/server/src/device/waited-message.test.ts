// A person's message that waited in the thread's queue, and what else joins or starts the turn that
// takes it: whose words end the use of their computer, and when the ten minutes run from.
import { describe, expect, it } from "@effect/vitest";
import {
  DEVICE_GRANT_TTL_MS,
  DEVICE_QUEUE_WAIT_MOST_MS,
  InvalidState,
  type QueueItemId,
  type SignedTurnGrant,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { ActingPerson } from "../embedding/person.ts";
import { SqlClient } from "../platform/unstable.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer } from "../runtime/test-harness.ts";
import {
  ADA,
  BO,
  deviceKey,
  fakeDevice,
  grantFor,
  idle,
  list,
  sentCount,
  setup,
  WORKSPACE,
} from "./device-tools.testing.ts";
import { DEVICE_RUN } from "./tools.ts";

const MINUTE = 60_000;
const RUN = { command: "npm test", reason: "check" };

/** A thread of Ada's with a turn of its own under way, and a clock to send by. */
const busy = (counts = true) =>
  Effect.gen(function* () {
    const key = deviceKey();
    const mac = fakeDevice(key, ADA, {}, ["read", "exec"], counts ? { waits: true } : {});
    const clock = { ahead: 0 };
    const now = () => Date.now() + clock.ahead;
    const w = yield* setup([mac.device], {}, now);
    yield* w.runtimes.send(w.thread.id, { text: "a wake", author: "server", wordsFrom: [] });
    yield* sentCount(w.session, 2);
    const grant = (fields = {}) => grantFor(key, w.thread.id, { issuedAt: now(), ...fields });
    return {
      ...w,
      ...mac,
      clock,
      grant,
      /** Ada's message, queued `ms` before the turn that takes it. */
      queues: (ms = 0, signed?: SignedTurnGrant) =>
        Effect.gen(function* () {
          clock.ahead = -ms;
          expect(yield* w.as(ADA.id).send(signed ?? grant())).toMatchObject({ queued: true });
          clock.ahead = 0;
        }),
      /** The running turn ends, and the next takes what is first in the queue. */
      next: Effect.gen(function* () {
        const sent = w.session.sent.length;
        yield* w.session.completeTurn();
        yield* sentCount(w.session, sent + 1);
      }),
      run: w.session.callTool(DEVICE_RUN, RUN),
    };
  });

type Busy = Effect.Success<ReturnType<typeof busy>>;
const MAY = { folders: ["site"] };

describe("a message that waited in the queue", () => {
  it.live("lets the turn that takes it ask, for ten minutes from then", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      expect(yield* list(w)).toMatchObject({ why: "nobody-wrote" });
      yield* w.queues(45 * MINUTE);
      expect(yield* list(w)).toMatchObject({ why: "nobody-wrote" });
      yield* w.next;
      expect(yield* w.run).toMatchObject({ exitCode: 0 });
      const waitedMs = w.asked[0]!.payload["waitedMs"] as number;
      expect(waitedMs).toBeGreaterThanOrEqual(45 * MINUTE);
      expect(waitedMs).toBeLessThan(46 * MINUTE);
      w.clock.ahead = DEVICE_GRANT_TTL_MS - MINUTE;
      expect(yield* list(w)).toMatchObject(MAY);
      w.clock.ahead = DEVICE_GRANT_TTL_MS + MINUTE;
      expect(yield* list(w)).toMatchObject({
        why: "grant-over",
        message: expect.stringContaining("they can do it now"),
      });
      w.clock.ahead = 0;
      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      expect(yield* list(w)).toMatchObject({ why: "turn-over" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("gives the running turn it is steered into the computer as well", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.queues(30 * MINUTE);
      const [item] = yield* w.store.listQueue(w.thread.id);
      yield* w.runtimes.steerQueued(w.thread.id, item!.id);
      expect(yield* list(w)).toMatchObject(MAY);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("doesn't count once it waited for more than an hour", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.queues(DEVICE_QUEUE_WAIT_MOST_MS + MINUTE);
      yield* w.next;
      expect(yield* list(w)).toMatchObject({
        why: "waited-too-long",
        message: expect.stringContaining("Ask them to write again"),
      });
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject(MAY);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("counts that hour from when it was signed, not from when it got here", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      const written = Date.now() - DEVICE_QUEUE_WAIT_MOST_MS - MINUTE;
      yield* w.queues(DEVICE_QUEUE_WAIT_MOST_MS - 4 * MINUTE, w.grant({ issuedAt: written }));
      yield* w.next;
      expect(yield* list(w)).toMatchObject({ why: "waited-too-long" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("counts for what is left of its ten minutes with an app from before", () =>
    Effect.gen(function* () {
      const w = yield* busy(false);
      yield* w.queues(4 * MINUTE);
      yield* w.next;
      expect(yield* w.run).toMatchObject({ exitCode: 0 });
      expect(w.asked[0]!.payload).not.toHaveProperty("waitedMs");
      w.clock.ahead = 7 * MINUTE;
      expect(yield* list(w)).toMatchObject({
        why: "waited-old-app",
        message: expect.stringContaining("update it"),
      });
      w.clock.ahead = 11 * MINUTE;
      expect(yield* list(w)).toMatchObject({ why: "grant-over" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("needs a new note once its writer changed it", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.queues();
      const [item] = yield* w.store.listQueue(w.thread.id);
      yield* w.runtimes
        .editQueued(w.thread.id, item!.id, { text: "something else" })
        .pipe(Effect.provideService(ActingPerson, ADA.id));
      yield* w.next;
      expect(yield* list(w)).toMatchObject({
        why: "edited",
        message: expect.stringContaining("Ask them to write again"),
      });
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject(MAY);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live.each([
    ["came from a browser", (w) => w.as(ADA.id).send(), "no-word"],
    [
      "has a note for another thread",
      (w) => w.queues(0, w.grant({ thread: "t-other" })),
      "not-connected",
    ],
    ["has another person's note", (w) => w.as(BO.id).send(w.grant()), "not-their-thread"],
    [
      "isn't known here, as after a restart",
      (w) =>
        w.runtimes
          .send(w.thread.id, { text: "go" })
          .pipe(Effect.provideService(ActingPerson, ADA.id)),
      "not-traced",
    ],
  ] satisfies ReadonlyArray<
    readonly [string, (w: Busy) => Effect.Effect<unknown, unknown>, string]
  >)("gives no computer where it %s", ([, sends, why]) =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* sends(w);
      yield* w.next;
      expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

/** A worker of the workspace's, in whose thread `people` wrote. */
const worker = (w: Busy, people: ReadonlyArray<string | undefined>) =>
  Effect.gen(function* () {
    const { id } = yield* w.runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      workspaceId: WORKSPACE as never,
    });
    yield* w.store.addThreadWords(id, { people });
    return id;
  });
const reports = (w: Busy, people: ReadonlyArray<string | undefined>) =>
  Effect.flatMap(worker(w, people), (id) =>
    w.runtimes.sendNotice(w.thread.id, "report", { text: "A report.", wordsFrom: [id] }),
  );

const ofHers = (w: Busy) => Effect.map(w.store.listQueue(w.thread.id), (queue) => queue[0]!);

it.live("another person's message ends it for the whole turn, also once it is withdrawn", () =>
  Effect.gen(function* () {
    const w = yield* busy();
    yield* w.as(ADA.id).steer(w.grant());
    yield* w.as(BO.id).steer();
    expect(yield* list(w)).toMatchObject({ why: "other-input" });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM messages WHERE json_extract(message, '$.metadata.sentBy') = ${BO.id}`;
    expect(yield* list(w)).toMatchObject({ why: "other-input" });
  }).pipe(Effect.provide(RuntimeTestLayer)),
);

describe("what counts as her own message", () => {
  it.live("isn't one another person saved, even with the same words", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.queues();
      const { id, input } = yield* ofHers(w);
      yield* w.runtimes
        .editQueued(w.thread.id, id, { text: input.text })
        .pipe(Effect.provideService(ActingPerson, BO.id));
      yield* w.next;
      expect(yield* list(w)).toMatchObject({ why: "not-their-thread" });
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject({ why: "not-their-thread" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("isn't enough where an earlier one in the turn isn't known here", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.runtimes
        .steer(w.thread.id, { text: "go" })
        .pipe(Effect.provideService(ActingPerson, ADA.id));
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject({ why: "not-traced" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("isn't one that never reached the turn, when its id comes back", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      let used: QueueItemId | undefined;
      const lost = new InvalidState({ message: "no", threadId: w.thread.id });
      yield* w.turns
        .steering(w.thread.id, ADA.id, { text: "go" }, w.grant(), (messageId) => {
          used = messageId;
          return Effect.fail(lost);
        })
        .pipe(Effect.flip);
      yield* w.runtimes
        .steer(w.thread.id, { text: "go" }, { messageId: used! })
        .pipe(Effect.provideService(ActingPerson, ADA.id));
      expect(yield* list(w)).toMatchObject({ why: "not-traced" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("isn't one from a chat outside, which neither gives nor takes the computer", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.runtimes
        .steer(w.thread.id, {
          text: "from a chat",
          conversation: { id: "c-1", label: "#ops" },
        })
        .pipe(Effect.provideService(ActingPerson, ADA.id));
      expect(yield* list(w)).toMatchObject({ why: "nobody-wrote" });
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject(MAY);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

describe("what else comes into the turn of a person's message", () => {
  const COMES: ReadonlyArray<
    readonly [
      string,
      (w: Busy) => Effect.Effect<unknown, unknown>,
      "keeps" | "other-input" | "untold",
    ]
  > = [
    [
      "a wake",
      (w) => w.runtimes.sendNotice(w.thread.id, "wake", { text: "Time.", wordsFrom: [] }),
      "keeps",
    ],
    ["a report from a worker only they wrote to", (w) => reports(w, [ADA.id]), "keeps"],
    [
      "a message of such a worker's",
      (w) =>
        Effect.flatMap(worker(w, [ADA.id]), (threadId) =>
          w.runtimes.steer(w.thread.id, {
            text: "from a thread",
            origin: { threadId, title: "Worker" } as never,
          }),
        ),
      "keeps",
    ],
    [
      "text from outside",
      (w) =>
        w.runtimes.sendNotice(w.thread.id, "review", { text: "A comment.", fromOutside: true }),
      "keeps",
    ],
    [
      "a report from a worker another person wrote to",
      (w) => reports(w, [ADA.id, BO.id]),
      "other-input",
    ],
    ["a report nobody can say who wrote part of", (w) => reports(w, [undefined]), "untold"],
    [
      "a message of a thread this server doesn't know",
      (w) =>
        w.runtimes.steer(w.thread.id, {
          text: "from a thread",
          origin: { threadId: "t-other" as ThreadId, title: "Other" } as never,
        }),
      "untold",
    ],
    [
      "a notice with words nobody vouches for",
      (w) => w.runtimes.sendNotice(w.thread.id, "review", { text: "A comment." }),
      "untold",
    ],
    ["another person's message", (w) => w.as(BO.id).steer(), "other-input"],
    [
      "a message whose writer isn't known",
      (w) => w.runtimes.steer(w.thread.id, { text: "by an integration" }),
      "untold",
    ],
  ];

  it.live.each(COMES)("after it: %s", ([, comes, does]) =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.queues();
      yield* w.next;
      expect(yield* list(w)).toMatchObject(MAY);
      yield* comes(w);
      const expected = does === "keeps" ? MAY : { refused: "no-device-turn", why: does };
      expect(yield* list(w)).toMatchObject(expected);
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject(expected);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("doesn't clear text nobody can place, when something harmless follows unasked", () =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* w.queues();
      yield* w.next;
      yield* w.runtimes.sendNotice(w.thread.id, "review", { text: "A comment." });
      yield* w.runtimes.sendNotice(w.thread.id, "wake", { text: "Time.", wordsFrom: [] });
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why: "untold" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live.each(COMES)("before it, in a turn a wake began: %s", ([, comes, does]) =>
    Effect.gen(function* () {
      const w = yield* busy();
      yield* comes(w);
      const { why } = yield* list(w);
      if (does === "keeps") expect(why).toBe("nobody-wrote");
      else expect([does, "not-their-thread"]).toContain(why);
      yield* w.as(ADA.id).steer(w.grant());
      expect(yield* list(w)).toMatchObject(does === "keeps" ? MAY : { refused: "no-device-turn" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
