// An answer to an orchestrator's own question, given in the app while its turn runs: it is the
// person's message, so the grant their desktop app signed for it is checked as a typed message's is.
import { describe, expect, it } from "@effect/vitest";
import type { DeviceNoGrant, SignedTurnGrant } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { ActingPerson } from "../embedding/person.ts";
import { hasGit } from "../git/test-repo.ts";
import { dreamHandlers } from "../orchestration/dream-handler.ts";
import { openOrchestrator, waitStatus } from "../orchestration/test-harness.ts";
import { inDreams } from "../orchestration/dreams-service-kit.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  ADA,
  BO,
  deviceKey,
  devicesOf,
  fakeDevice,
  grantFor,
  ORIGIN,
} from "./device-tools.testing.ts";
import { LentDeviceTurns, makeDeviceTurns } from "./turns.ts";

const QUESTIONS =
  "# Questions\n\n- Q1 (opened 2026-09-20): retry on 429?\n- Q2 (opened 2026-09-20): keep MSI?\n";

const world = <A, E>(
  test: (w: {
    readonly key: ReturnType<typeof deviceKey>;
    readonly thread: string;
    readonly asked: () => Effect.Effect<unknown>;
    readonly words: () => Effect.Effect<unknown>;
    readonly says: (grant?: SignedTurnGrant) => Effect.Effect<unknown, unknown>;
    readonly answers: (
      questionId: "Q1" | "Q2",
      grant?: SignedTurnGrant,
      person?: string,
      deviceNone?: DeviceNoGrant,
    ) => Effect.Effect<{ readonly delivered: string }, unknown>;
  }) => Effect.Effect<A, E>,
) =>
  inDreams((dreams) =>
    Effect.gen(function* () {
      const key = deviceKey();
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const turns = makeDeviceTurns({
        devices: devicesOf([fakeDevice(key, ADA).device]),
        origin: ORIGIN,
        store,
        recheckEvery: Duration.millis(5),
      });
      const handlers = yield* dreamHandlers.pipe(Effect.provideService(LentDeviceTurns, turns));
      const { workspaceId, thread } = yield* openOrchestrator(dreams).pipe(
        Effect.provideService(ActingPerson, ADA.id),
      );
      yield* handlers["memory.write"]({ workspaceId, path: "questions.md", content: QUESTIONS });
      return yield* test({
        key,
        thread: thread.id,
        asked: () =>
          Effect.map(turns.standing(thread.id), ({ turn, none }) => turn?.deviceId ?? none?.why),
        words: () => store.threadWords(thread.id),
        says: (grant) =>
          turns
            .sending(
              thread.id,
              ADA.id,
              { text: "Plan it." },
              grant,
              runtimes.send(thread.id, { text: "Plan it." }),
            )
            .pipe(
              Effect.provideService(ActingPerson, ADA.id),
              Effect.andThen(waitStatus(thread.id, "running")),
              Effect.provideService(ThreadRuntimes, runtimes),
            ),
        answers: (questionId, deviceGrant, person = ADA.id, deviceNone) =>
          handlers["question.answer"]({
            workspaceId,
            questionId,
            question: "",
            answer: "Yes.",
            ...(deviceGrant === undefined ? {} : { deviceGrant }),
            ...(deviceNone === undefined ? {} : { deviceNone }),
          }).pipe(Effect.provideService(ActingPerson, person)),
      });
    }),
  );

describe.skipIf(!hasGit)("an answer to an orchestrator's question while its turn runs", () => {
  it.effect("keeps the computer when the desktop app signed for it", () =>
    world(({ key, thread, asked, says, answers }) =>
      Effect.gen(function* () {
        yield* says(grantFor(key, thread));
        expect(yield* asked()).toBe(key.id);
        expect(yield* answers("Q1", grantFor(key, thread))).toMatchObject({
          delivered: "steered",
        });
        expect(yield* asked()).toBe(key.id);
      }),
    ),
  );

  it.effect("gives the turn no computer when it came from a browser or a phone", () =>
    world(({ key, thread, asked, says, answers }) =>
      Effect.gen(function* () {
        yield* says(grantFor(key, thread));
        yield* answers("Q1");
        expect(yield* asked()).toBe("no-word");
        // As after a typed message from a browser: the next one from the app counts again.
        yield* answers("Q2", grantFor(key, thread));
        expect(yield* asked()).toBe(key.id);
      }),
    ),
  );

  it.effect.each([
    ["signed for another thread", (key) => grantFor(key, "t-other")],
    ["signed by another computer", (_key, thread) => grantFor(deviceKey(), thread)],
    [
      "that ran out",
      (key, thread) => grantFor(key, thread, { issuedAt: Date.now() - 11 * 60_000 }),
    ],
  ] satisfies ReadonlyArray<
    readonly [string, (key: ReturnType<typeof deviceKey>, thread: string) => SignedTurnGrant]
  >)("gives none for a grant %s", ([, grant]) =>
    world(({ key, thread, asked, says, answers }) =>
      Effect.gen(function* () {
        yield* says(grantFor(key, thread));
        yield* answers("Q1", grant(key, thread));
        expect(yield* asked()).toBe("not-connected");
      }),
    ),
  );

  it.effect("says why the app gave no note, so the agent can say how to change it", () =>
    world(({ asked, says, answers }) =>
      Effect.gen(function* () {
        yield* says();
        yield* answers("Q1", undefined, ADA.id, { why: "not-lent", how: "Lend a Folder" });
        expect(yield* asked()).toBe("not-lent");
      }),
    ),
  );

  it.effect("ends it for good when somebody else answered, with whatever grant", () =>
    world(({ key, thread, asked, says, answers }) =>
      Effect.gen(function* () {
        yield* says(grantFor(key, thread));
        yield* answers("Q1", grantFor(key, thread), BO.id);
        expect(yield* asked()).toBe("other-input");
        yield* answers("Q2", grantFor(key, thread));
        expect(yield* asked()).toBe("other-input");
      }),
    ),
  );

  it.effect("gives the turn it starts the computer", () =>
    world(({ key, thread, asked, words, answers }) =>
      Effect.gen(function* () {
        expect(yield* answers("Q1", grantFor(key, thread))).toMatchObject({ delivered: "sent" });
        expect(yield* asked()).toBe(key.id);
        // It is known as theirs, so it ends no folder's permission in the thread either.
        expect(yield* words()).toMatchObject({ writers: [ADA.id], untold: false });
      }),
    ),
  );
});
