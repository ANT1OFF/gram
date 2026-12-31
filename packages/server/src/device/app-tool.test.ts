// A thread using lent apps: one question for them all, how long the yes lasts, and each step.
import { describe, expect, it } from "@effect/vitest";
import { DEVICE_GRANT_TTL_MS } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { bindAppTools } from "../app-tools/registry.ts";
import { ActionRefused } from "../embedding/guard.ts";
import { waitReal } from "../orchestration/test-harness.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { DEVICE_APP } from "./app-tool.ts";
import {
  ADA,
  BO,
  NUMBERS,
  deviceKey,
  grantFor,
  type Asked,
  fakeDevice,
  sentCount,
  idle,
  setup,
  list,
} from "./device-tools.testing.ts";

const opened = (
  answers?: Parameters<typeof fakeDevice>[2],
  lent?: Parameters<typeof fakeDevice>[4],
) =>
  Effect.gen(function* () {
    const key = deviceKey();
    const { device, asked } = fakeDevice(key, ADA, answers, undefined, lent);
    const w = yield* setup([device]);
    const grant = grantFor(key, w.thread.id);
    yield* w.send(ADA.id, grant);
    yield* sentCount(w.session, 2);
    const use = (input: Record<string, unknown>) => w.session.callTool(DEVICE_APP, input);
    return { ...w, key, asked, use, grant };
  });

const MAIL = { id: "a-fedcba9876543210", label: "Mail" };
const TOGETHER = { apps: [NUMBERS, MAIL], appTasks: true };
const actions = (asked: ReadonlyArray<Asked>) =>
  asked
    .filter(({ call }) => call === "app")
    .map(({ payload }) => [payload.appId, (payload.action as { kind: string }).kind]);

describe("using apps for as long as the turn lasts", () => {
  it.effect("asks once for them all, and lets them go when the turn ends", () =>
    Effect.gen(function* () {
      const w = yield* opened(undefined, TOGETHER);
      yield* w.use({ step: "open", apps: ["Numbers", "Mail"], reason: "send the budget" });
      expect(w.asked[0]?.payload).toMatchObject({
        appId: NUMBERS.id,
        action: { kind: "open", task: { apps: [NUMBERS.id, MAIL.id] } },
      });
      expect(w.sunk[0]).toMatchObject({ data: { app: "Numbers", apps: ["Numbers", "Mail"] } });
      yield* w.use({ step: "type", app: "Mail", text: "Hi" });
      expect(yield* w.use({ step: "look" })).toMatchObject({ refused: "unknown-app" });
      yield* w.use({ step: "open", app: "Mail" });
      expect(actions(w.asked)).toEqual([
        [NUMBERS.id, "open"],
        [MAIL.id, "type"],
        [MAIL.id, "look"],
      ]);
      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      yield* TestClock.adjust("1 second");
      yield* waitFor(
        "the apps are let go",
        Effect.sync(() => w.asked.length === 4),
      );
      expect(w.asked[3]?.payload).toMatchObject({ grant: w.grant, action: { kind: "close" } });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("goes on once the message's ten minutes are over, for the apps alone", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA, undefined, undefined, TOGETHER);
      const w = yield* setup([device]);
      const grant = grantFor(key, w.thread.id, {
        issuedAt: Date.now() - DEVICE_GRANT_TTL_MS + 1_500,
      });
      yield* w.send(ADA.id, grant);
      yield* sentCount(w.session, 2);
      const use = (input: Record<string, unknown>) => w.session.callTool(DEVICE_APP, input);
      yield* use({ step: "open", app: "Numbers" });
      yield* Effect.sleep(Duration.millis(1_600));
      expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why: "grant-over" });
      expect(yield* use({ step: "look" })).toMatchObject({ parts: expect.anything() });
      expect(asked.at(-1)?.payload).toMatchObject({ grant, action: { kind: "look" } });
      yield* w.as(ADA.id).steer(undefined, { why: "not-lent" });
      expect(yield* use({ step: "look" })).toMatchObject({ parts: expect.anything() });
      yield* w.as(BO.id).steer();
      expect(yield* use({ step: "look" })).toMatchObject({ why: "other-input" });
      yield* waitReal(
        "the app is let go",
        Effect.sync(() => actions(asked).at(-1)?.[1] === "close"),
      );
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("asks again, for all of them, when one more is needed", () =>
    Effect.gen(function* () {
      const w = yield* opened(undefined, TOGETHER);
      yield* w.use({ step: "open", app: "Numbers" });
      yield* w.use({ step: "open", app: "Mail" });
      expect(w.asked[1]?.payload).toMatchObject({
        appId: MAIL.id,
        action: { kind: "open", task: { apps: [MAIL.id, NUMBERS.id] } },
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("lets them go when the turn ends before the first answer is heard", () =>
    Effect.gen(function* () {
      const w = yield* opened({ app: Effect.never }, TOGETHER);
      yield* w.use({ step: "open", apps: ["Numbers", "Mail"] }).pipe(Effect.forkScoped);
      yield* waitFor(
        "the question",
        Effect.sync(() => w.asked.length === 1),
      );
      yield* w.session.completeTurn();
      yield* waitFor(
        "the apps are let go",
        Effect.sync(() => actions(w.asked).length === 2),
      );
      expect(actions(w.asked)[1]).toEqual([NUMBERS.id, "close"]);
      expect(w.asked.at(-1)?.payload).toMatchObject({ grant: w.grant });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("takes a no to the apps as final, whichever is named first", () =>
    Effect.gen(function* () {
      const w = yield* opened({ app: { kind: "refused", why: "not-allowed-by-person" } }, TOGETHER);
      yield* w.use({ step: "open", apps: ["Numbers", "Mail"] });
      expect(yield* w.use({ step: "open", apps: ["Mail", "Numbers"] })).toMatchObject({
        refused: "not-allowed-by-person",
      });
      expect(w.asked).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("sends no second close after the thread's own", () =>
    Effect.gen(function* () {
      const w = yield* opened(undefined, TOGETHER);
      yield* w.use({ step: "open", app: "Numbers" });
      yield* w.use({ step: "close" });
      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      yield* Effect.sleep(Duration.millis(50));
      expect(actions(w.asked).map(([, kind]) => kind)).toEqual(["open", "close"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("asks an app from before this for one app at a time", () =>
    Effect.gen(function* () {
      const w = yield* opened(undefined, { apps: [NUMBERS, MAIL] });
      expect(yield* w.use({ step: "open", apps: ["Numbers", "Mail"] })).toMatchObject({
        refused: "one-app",
      });
      yield* w.use({ step: "open", app: "Mail" });
      expect(w.asked.map(({ payload }) => payload.action)).toEqual([{ kind: "open" }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

describe("using a lent app", () => {
  it.effect("names the lent apps without asking, and sends each step to the one it names", () =>
    Effect.gen(function* () {
      const w = yield* opened();
      expect(yield* w.use({ step: "apps" })).toEqual({ apps: ["Numbers"] });
      expect(yield* w.use({ step: "open", app: "Mail" })).toMatchObject({
        refused: "unknown-app",
        apps: ["Numbers"],
      });
      expect(w.asked).toEqual([]);
      const seen = yield* w.use({ step: "open", app: "Numbers", reason: "add a row" });
      expect(seen).toMatchObject({
        parts: [
          { type: "text", text: expect.stringContaining("[1] cell A1") },
          { type: "image", data: "aGk=", mimeType: "image/png" },
        ],
      });
      yield* w.use({ step: "click", element: 1, count: 2 });
      yield* w.use({ step: "click", x: 10.4, y: 20 });
      yield* w.use({ step: "key", key: "s", modifiers: ["cmd"] });
      expect(w.asked.map(({ payload }) => [payload.appId, payload.action])).toEqual([
        [NUMBERS.id, { kind: "open" }],
        [NUMBERS.id, { kind: "click", at: { element: 1 }, count: 2 }],
        [NUMBERS.id, { kind: "click", at: { x: 10, y: 20 } }],
        [NUMBERS.id, { kind: "key", key: "s", modifiers: ["cmd"] }],
      ]);
      expect(w.asked[0]?.payload).toMatchObject({ reason: "add a row", actor: { id: ADA.id } });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("sends no step that is missing something", () =>
    Effect.gen(function* () {
      const w = yield* opened();
      for (const input of [
        { step: "click", x: 1 },
        { step: "type" },
        { step: "key", key: "not a key" },
        { step: "scroll", amount: 3 },
        { step: "click", element: 1, count: 9 },
      ])
        expect(yield* w.use(input), JSON.stringify(input)).toMatchObject({ refused: "bad-step" });
      expect(w.asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("tells the audit how much was typed, and never what", () =>
    Effect.gen(function* () {
      const w = yield* opened();
      yield* w.use({ step: "type", text: "hunter2" });
      expect(w.sunk[0]).toMatchObject({
        type: "device.requested",
        data: { kind: "app", app: "Numbers", step: "type", characters: 7 },
      });
      expect(JSON.stringify(w.sunk)).not.toContain("hunter2");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("asks the decision hook about each step, without the text", () =>
    Effect.gen(function* () {
      const w = yield* opened();
      const questions: Array<unknown> = [];
      const refuse: Parameters<typeof bindAppTools>[3] = (_id, question) =>
        Effect.suspend(() => {
          questions.push(question);
          return Effect.fail(new ActionRefused({ message: "Refused by policy (device)." }));
        });
      const tool = bindAppTools(w.tools, w.thread.id, undefined, refuse).find(
        ({ descriptor }) => descriptor.name === DEVICE_APP,
      )!;
      const failure = yield* tool.run({ step: "type", text: "hunter2" }).pipe(Effect.flip);
      expect(failure.message).toContain("Refused by policy");
      expect(questions).toEqual([
        {
          action: "device",
          initiator: "agent",
          detail: {
            kind: "app",
            device: w.key.id,
            person: ADA.id,
            app: "Numbers",
            step: "type",
            characters: 7,
          },
        },
      ]);
      expect(w.asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("asks nothing more of an app the person stopped, in that turn", () =>
    Effect.gen(function* () {
      const w = yield* opened({ app: { kind: "refused", why: "app-stopped" } });
      expect(yield* w.use({ step: "look" })).toMatchObject({ refused: "app-stopped" });
      expect(yield* w.use({ step: "open" })).toMatchObject({ refused: "app-stopped" });
      expect(w.asked).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("opens nothing again in a turn whose device can't start using apps", () =>
    Effect.gen(function* () {
      const w = yield* opened({
        app: { kind: "refused", why: "app-unavailable", cantStart: true },
      });
      const first = yield* w.use({ step: "open" });
      expect(first).toMatchObject({ refused: "app-cant-start" });
      const { message } = first as { message: string };
      expect(message).toContain("trying again won't help");
      expect(message).toContain("Don't ask for the same thing again in this turn.");
      expect(message).not.toContain("Open it again");
      expect(yield* w.use({ step: "open" })).toMatchObject({ refused: "app-cant-start" });
      expect(w.asked).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("lets an app that only didn't answer be opened again", () =>
    Effect.gen(function* () {
      const w = yield* opened({ app: { kind: "refused", why: "app-failed" } });
      expect(yield* w.use({ step: "open" })).toMatchObject({
        refused: "app-failed",
        message: "The app didn't answer. Open it again, which asks the person.",
      });
      yield* w.use({ step: "open" });
      expect(w.asked).toHaveLength(2);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
