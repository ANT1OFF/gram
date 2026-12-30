// What Gram has to tell a thread waits while the turn it would join may use its person's computer:
// real digests, over the device tools as the server makes them. It only ever delays: what a digest
// counts as is in `digest-words.test.ts`.
import { describe, expect, it } from "@effect/vitest";
import type { RequestId, SignedTurnGrant, ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ActingPerson } from "../embedding/person.ts";
import { hasGit } from "../git/test-repo.ts";
import {
  makeWorld,
  openOrchestrator,
  settle,
  waitReal,
  waitSent,
  waitStatus,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import type { FakeSession } from "../runtime/fake-agent.ts";
import { respondAsShown, RuntimeTestLayer } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  ADA,
  deviceKey,
  devicesOf,
  fakeDevice,
  grantFor,
  ORIGIN,
  RAN,
  setup,
} from "./device-tools.testing.ts";
import type { Devices } from "./devices.ts";
import { HERS } from "./digest-place.testing.ts";
import { LentDevices } from "./service.ts";
import { DEVICE_RUN, DeviceToolsLive } from "./tools.ts";
import { BIND_WAIT, DEVICE_NEWS_WAIT_MOST_MS, LentDeviceTurns, makeDeviceTurns } from "./turns.ts";

const START = 1_800_000_000_000;
const MINUTE = 60_000;

const clock = Effect.gen(function* () {
  let time = START;
  yield* TestClock.setTime(START);
  const pass = (ms: number) =>
    Effect.gen(function* () {
      for (let left = ms; left > 0; left -= MINUTE) {
        time += Math.min(left, MINUTE);
        yield* TestClock.adjust(Duration.millis(Math.min(left, MINUTE)));
        yield* settle;
      }
    });
  return { now: () => time, pass };
});

/** The device tools as the server has them, over a computer that runs a command until `finish`. */
const lending = (now: () => number) =>
  Effect.gen(function* () {
    const key = deviceKey();
    const finish = yield* Deferred.make<void>();
    const exec = Stream.concat(
      Stream.fromIterable(RAN.slice(0, 2)),
      Stream.concat(
        Stream.fromEffect(Deferred.await(finish)).pipe(Stream.drain),
        Stream.fromIterable(RAN.slice(2)),
      ),
    );
    const { device, asked } = fakeDevice(key, ADA, { exec });
    const devices = devicesOf([device]) as unknown as Devices;
    const turns = makeDeviceTurns({ devices, origin: ORIGIN, store: yield* ThreadStore, now });
    yield* Layer.build(
      DeviceToolsLive.pipe(
        Layer.provide(Layer.succeed(LentDevices)(devices)),
        Layer.provide(Layer.succeed(LentDeviceTurns)(turns)),
      ),
    );
    const runtimes = yield* ThreadRuntimes;
    return {
      turns,
      asked,
      finish: Deferred.succeed(finish, undefined),
      signed: (threadId: ThreadId) => grantFor(key, threadId, { issuedAt: now() }),
      /** Ada writes to the thread at rest, from the Mac app when the message is signed. */
      write: (threadId: ThreadId, grant?: SignedTurnGrant) =>
        turns
          .sending(
            threadId,
            ADA.id,
            { text: "run it" },
            grant,
            runtimes.send(threadId, { text: "run it" }),
          )
          .pipe(
            Effect.provideService(ActingPerson, ADA.id),
            Effect.andThen(waitStatus(threadId, "running")),
          ),
    };
  });

const opened = (world: World, now: () => number) =>
  Effect.gen(function* () {
    const mac = yield* lending(now);
    const orchestration = yield* Orchestration;
    const runtimes = yield* ThreadRuntimes;
    const sql = yield* SqlClient.SqlClient;
    const { workspaceId, thread, session } = yield* openOrchestrator(world).pipe(
      Effect.provideService(ActingPerson, ADA.id),
    );
    yield* waitStatus(thread.id, "idle");
    yield* sql`UPDATE thread_words SET words = ${JSON.stringify(HERS)}
      WHERE thread_id = ${thread.id}`;
    return {
      ...mac,
      orchestration,
      runtimes,
      workspaceId,
      thread,
      session,
      news: (text: string) => orchestration.addNote(workspaceId, text, "news"),
      fromMac: Effect.suspend(() => mac.write(thread.id, mac.signed(thread.id))),
      /** She adds to the running turn, from the Mac app. */
      addFromMac: Effect.suspend(() =>
        mac.turns.steering(
          thread.id,
          ADA.id,
          { text: "and this" },
          mac.signed(thread.id),
          (messageId) =>
            runtimes.steer(
              thread.id,
              { text: "and this" },
              { keep: true, ...(messageId === undefined ? {} : { messageId }) },
            ),
        ),
      ).pipe(Effect.provideService(ActingPerson, ADA.id)),
      /** The turn uses an app on the Mac, as after its person's yes there. */
      useApps: Effect.gen(function* () {
        const turn =
          (yield* mac.turns.usingApps(thread.id)) ?? (yield* mac.turns.current(thread.id));
        turn!.appTask = { grant: turn!.grant!, apps: new Set(["a-0123456789abcdef"]) };
      }),
      run: Effect.gen(function* () {
        const tool = (yield* AppToolRegistry)
          .forTransport(thread.id, "orchestrator")
          .find(({ descriptor }) => descriptor.name === DEVICE_RUN)!;
        return yield* tool.run({ command: "make release", reason: "publish it" });
      }),
    };
  });

const CARDS = [
  {
    card: "an approval",
    status: "needsApproval",
    request: {
      kind: "approval",
      toolName: "Bash",
      displayName: "Bash",
      input: {},
      suggestions: [],
    },
    answer: { kind: "approval", decision: "allow", scope: "once" },
  },
  {
    card: "a question",
    status: "needsInput",
    request: { kind: "question", questions: [] },
    answer: { kind: "question", answers: {} },
  },
];

const heard = (session: FakeSession, text: string) => ({
  steered: session.steered.filter((input) => input.text.includes(text)).length,
  sent: session.sent.filter((input) => input.text.includes(text)).length,
});
const UNHEARD = { steered: 0, sent: 0 };
const hears = (session: FakeSession, text: string, how: "steered" | "sent") =>
  waitReal(
    `${text} ${how}`,
    Effect.sync(() => heard(session, text)[how] === 1),
  );

const inWorld = <A>(
  body: (world: World, time: Effect.Success<typeof clock>) => Effect.Effect<A, unknown, never>,
) =>
  Effect.gen(function* () {
    const time = yield* clock;
    return yield* body(yield* makeWorld, time);
  }) as Effect.Effect<A>;

describe("a turn asked whether news is to wait", () => {
  it.effect("says so while a message from the Mac app is being sent, and never waits itself", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const during = (grant?: SignedTurnGrant) =>
        Effect.gen(function* () {
          let said: boolean | undefined;
          yield* w.turns.sending(
            w.thread.id,
            ADA.id,
            { text: "go" },
            grant,
            Effect.gen(function* () {
              said = yield* w.turns.keepsNewsOut(w.thread.id);
              return { queued: true };
            }),
          );
          return said;
        });
      expect(yield* during(grantFor(key, w.thread.id))).toBe(true);
      expect(yield* during()).toBe(false);
      expect(yield* w.turns.keepsNewsOut(w.thread.id)).toBe(false);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("says so for seconds at most when that message's sending hangs", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      let time = START;
      const w = yield* setup([device], {}, () => time);
      const sending = yield* Effect.forkScoped(
        w.turns.sending(
          w.thread.id,
          ADA.id,
          { text: "go" },
          grantFor(key, w.thread.id, { issuedAt: time }),
          Effect.never,
        ),
      );
      yield* Effect.yieldNow;
      expect(yield* w.turns.keepsNewsOut(w.thread.id)).toBe(true);
      time += Duration.toMillis(BIND_WAIT);
      expect(yield* w.turns.keepsNewsOut(w.thread.id)).toBe(false);
      yield* Fiber.interrupt(sending);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});

describe.skipIf(!hasGit)("a digest for a turn that may use its person's computer", () => {
  it.effect("waits before, during and after a command, and comes as the turn ends, once", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.fromMac;
          yield* w.news("BEFORE");
          yield* pass(2 * MINUTE);
          expect(heard(w.session, "BEFORE")).toEqual(UNHEARD);

          const command = yield* Effect.forkScoped(w.run);
          yield* waitReal(
            "the command",
            Effect.sync(() => w.asked.length === 1),
          );
          yield* w.news("DURING");
          yield* pass(MINUTE);
          expect(heard(w.session, "DURING")).toEqual(UNHEARD);
          yield* w.finish;
          expect(yield* Fiber.join(command)).toMatchObject({ exitCode: 0 });

          yield* w.news("AFTER");
          yield* pass(2 * MINUTE);
          expect(heard(w.session, "AFTER")).toEqual(UNHEARD);
          expect(yield* w.turns.standing(w.thread.id)).toMatchObject({ turn: {} });

          yield* w.session.completeTurn("done");
          yield* hears(w.session, "AFTER", "sent");
          const digest = w.session.sent.at(-1)?.text ?? "";
          for (const text of ["BEFORE", "DURING", "AFTER"]) {
            expect(digest).toContain(text);
            expect(heard(w.session, text)).toEqual({ steered: 0, sent: 1 });
          }
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect("joins the turn once the message's ten minutes are over", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.fromMac;
          yield* w.news("LATER");
          yield* pass(9 * MINUTE);
          expect(heard(w.session, "LATER")).toEqual(UNHEARD);
          yield* pass(2 * MINUTE);
          yield* hears(w.session, "LATER", "steered");
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect("waits while apps are used there, for twenty minutes from the message at most", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.fromMac;
          yield* w.useApps;
          yield* w.news("LATER");
          yield* pass(DEVICE_NEWS_WAIT_MOST_MS - MINUTE);
          expect(heard(w.session, "LATER")).toEqual(UNHEARD);
          yield* pass(2 * MINUTE);
          yield* hears(w.session, "LATER", "steered");
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect("waits twenty minutes anew after each message from the Mac app", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.fromMac;
          yield* w.useApps;
          yield* w.news("LATER");
          yield* pass(18 * MINUTE);
          yield* w.addFromMac;
          yield* pass(DEVICE_NEWS_WAIT_MOST_MS - MINUTE);
          expect(heard(w.session, "LATER")).toEqual(UNHEARD);
          yield* pass(2 * MINUTE);
          yield* hears(w.session, "LATER", "steered");
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect("waits no longer for anything the agent does", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.fromMac;
          yield* w.finish;
          yield* w.news("LATER");
          for (let minute = 0; minute < 9; minute += 3) {
            expect(yield* w.run).toMatchObject({ exitCode: 0 });
            yield* pass(3 * MINUTE);
          }
          yield* w.useApps;
          yield* pass(5 * MINUTE);
          yield* w.useApps;
          yield* w.run;
          yield* w.news("MORE");
          yield* pass(5 * MINUTE);
          expect(heard(w.session, "LATER")).toEqual(UNHEARD);
          yield* w.run;
          yield* pass(2 * MINUTE);
          yield* hears(w.session, "LATER", "steered");
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect.each(CARDS)(
    "waits when it arrives behind $card, and joins once the ten minutes are over",
    (each) =>
      inWorld((world, { now, pass }) =>
        withServer(
          world,
          Effect.gen(function* () {
            const w = yield* opened(world, now);
            const id = "r1" as RequestId;
            yield* w.fromMac;
            yield* w.session.emit({ type: "request", request: { id, ...each.request } } as never);
            yield* waitStatus(w.thread.id, each.status);
            yield* w.news("LATER");
            yield* pass(MINUTE);
            yield* respondAsShown(w.runtimes, w.thread.id, id, each.answer as never).pipe(
              Effect.provideService(ActingPerson, ADA.id),
            );
            yield* waitStatus(w.thread.id, "running");
            yield* pass(8 * MINUTE);
            expect(heard(w.session, "LATER")).toEqual(UNHEARD);
            yield* pass(3 * MINUTE);
            yield* hears(w.session, "LATER", "steered");
          }),
        ).pipe(Effect.orDie),
      ),
  );

  it.effect.each(CARDS)(
    "comes when it arrived behind $card just before the ten minutes ended",
    (each) =>
      inWorld((world, { now, pass }) =>
        withServer(
          world,
          Effect.gen(function* () {
            const w = yield* opened(world, now);
            const id = "r1" as RequestId;
            yield* w.fromMac;
            yield* w.session.emit({ type: "request", request: { id, ...each.request } } as never);
            yield* waitStatus(w.thread.id, each.status);
            yield* pass(9 * MINUTE - 4_000);
            yield* w.news("LATER");
            yield* pass(MINUTE + 6_000);
            expect(heard(w.session, "LATER")).toEqual(UNHEARD);
            yield* respondAsShown(w.runtimes, w.thread.id, id, each.answer as never).pipe(
              Effect.provideService(ActingPerson, ADA.id),
            );
            yield* waitStatus(w.thread.id, "running");
            yield* pass(3 * MINUTE);
            yield* hears(w.session, "LATER", "steered");
          }),
        ).pipe(Effect.orDie),
      ),
  );

  it.effect("comes after a turn that failed", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.fromMac;
          yield* w.news("LATER");
          yield* pass(MINUTE);
          expect(heard(w.session, "LATER")).toEqual(UNHEARD);
          yield* w.session.emit({
            type: "turnEnd",
            finish: "error",
            error: "the model failed",
          } as never);
          yield* hears(w.session, "LATER", "sent");
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect("holds back neither what its person writes nor an interrupt", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.fromMac;
          yield* w.news("LATER");
          yield* pass(MINUTE);
          yield* w.runtimes
            .steer(w.thread.id, { text: "HERS" })
            .pipe(Effect.provideService(ActingPerson, ADA.id));
          expect(heard(w.session, "HERS")).toEqual({ steered: 1, sent: 0 });
          expect(heard(w.session, "LATER")).toEqual(UNHEARD);
          yield* w.runtimes.interrupt(w.thread.id);
          yield* waitReal(
            "the interrupt",
            Effect.sync(() => w.session.runningAtInterrupt.length === 1),
          );
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect("joins at once a turn whose message came without the app's word, as before", () =>
    inWorld((world, { now, pass }) =>
      withServer(
        world,
        Effect.gen(function* () {
          const w = yield* opened(world, now);
          yield* w.write(w.thread.id);
          yield* w.news("NOW");
          yield* pass(MINUTE);
          yield* hears(w.session, "NOW", "steered");
        }),
      ).pipe(Effect.orDie),
    ),
  );

  it.effect("is told after a restart that came while it waited", () =>
    inWorld((world, { now, pass }) =>
      Effect.gen(function* () {
        const { thread } = yield* withServer(
          world,
          Effect.gen(function* () {
            const w = yield* opened(world, now);
            yield* w.fromMac;
            yield* w.news("LATER");
            yield* pass(MINUTE);
            expect(heard(w.session, "LATER")).toEqual(UNHEARD);
            return w;
          }),
        );
        yield* withServer(
          world,
          Effect.gen(function* () {
            yield* lending(now);
            yield* pass(2 * MINUTE);
            const session = yield* waitSent(thread.id, 1);
            yield* waitReal(
              "the digest",
              Effect.sync(() => {
                const { sent, steered } = heard(session, "LATER");
                return sent + steered === 1;
              }),
            );
          }),
        );
      }).pipe(Effect.orDie),
    ),
  );
});
