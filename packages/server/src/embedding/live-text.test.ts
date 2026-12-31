import { describe, expect, it } from "@effect/vitest";
import { MessageId, ThreadId, TurnId } from "@gram/contracts";
import type { LiveAnswer, LivePush } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import type { LiveTurn } from "../runtime/thread-runtimes-shape.ts";
import { sendLiveText } from "./live-text.ts";

const id = ThreadId.make("thr_1");

const pass = (ms: number) => TestClock.adjust(Duration.millis(ms));

const receiver = Effect.gen(function* () {
  const part = { type: "text" as const, text: "Hello there ", state: "streaming" as const };
  const state = {
    follows: true,
    fails: false,
    on: true,
    held: undefined as undefined | { run: number; rev: number },
    turns: [] as Array<LiveTurn>,
    pushes: [] as Array<LivePush>,
  };
  const begin = () => {
    state.turns = [
      {
        threadId: id,
        turnId: TurnId.make("turn_1"),
        seq: 1,
        messages: [{ id: MessageId.make("a1"), metadata: undefined, parts: [part] }],
      },
    ];
  };
  const write = (more: string) => {
    part.text += more;
    state.turns = state.turns.map((turn) => ({ ...turn, seq: turn.seq + 1 }));
  };
  yield* TestClock.adjust(Duration.millis(1_000));
  yield* sendLiveText({
    on: Effect.sync(() => state.on),
    turns: Effect.sync(() => state.turns),
    send: (push) =>
      Effect.suspend(() => {
        state.pushes.push(push);
        if (state.fails) return Effect.fail(new Error("down"));
        for (const { rev, full } of push.turns)
          if (state.follows && (full || state.held?.run === push.run))
            state.held = { run: push.run, rev };
        const watched = state.follows ? [{ threadId: id, ...state.held }] : [];
        return Effect.succeed({ watched } satisfies LiveAnswer);
      }),
  }).pipe(Effect.forkScoped);
  const sent = () => state.pushes.splice(0);
  return { state, begin, write, sent };
});

const turnsIn = (pushes: ReadonlyArray<LivePush>) => pushes.flatMap(({ turns }) => turns);

describe("the text of running turns", () => {
  it.effect("asks for nothing at rest, and sends no text nobody follows", () =>
    Effect.gen(function* () {
      const { state, begin, write, sent } = yield* receiver;
      yield* pass(5_000);
      expect(sent()).toEqual([]);
      state.follows = false;
      begin();
      yield* pass(3_000);
      write("more ");
      yield* pass(3_000);
      const asked = sent();
      expect(turnsIn(asked)).toEqual([]);
      expect(asked.length).toBeGreaterThan(4);
      expect(asked.length).toBeLessThan(9);
    }),
  );

  it.effect("sends a followed turn whole, then what changed, then that it is over", () =>
    Effect.gen(function* () {
      const { state, begin, write, sent } = yield* receiver;
      begin();
      yield* pass(1_000);
      const [first, ...none] = turnsIn(sent());
      expect(first).toMatchObject({
        full: true,
        turnId: "turn_1",
        messages: [{ id: "a1", parts: 1 }],
      });
      expect(first?.pieces).toHaveLength(2);
      expect(none).toEqual([]);
      write("friend ");
      yield* pass(250);
      const [more] = turnsIn(sent());
      expect(more).toMatchObject({ full: false });
      expect(more?.pieces).toHaveLength(1);
      expect(more?.pieces[0]?.body).toContain("friend");
      state.turns = [];
      yield* pass(250);
      expect(sent()).toMatchObject([{ turns: [], over: [id] }]);
      yield* pass(5_000);
      expect(sent()).toEqual([]);
    }),
  );

  it.effect("sends all of it again when the receiver lost it, and after a failed send", () =>
    Effect.gen(function* () {
      const { state, begin, write, sent } = yield* receiver;
      begin();
      yield* pass(1_000);
      sent();
      state.held = undefined;
      yield* pass(1_500);
      expect(turnsIn(sent())).toMatchObject([{ full: true }]);
      state.fails = true;
      write("lost ");
      yield* pass(250);
      state.fails = false;
      sent();
      yield* pass(2_000);
      const [again] = turnsIn(sent());
      expect(again).toMatchObject({ full: true });
      expect(JSON.stringify(again?.pieces)).toContain("lost");
    }),
  );

  it.effect("says a silent turn is still there, and sends nothing over a later server's", () =>
    Effect.gen(function* () {
      const { state, begin, sent } = yield* receiver;
      begin();
      yield* pass(1_000);
      sent();
      yield* pass(61_000);
      expect(turnsIn(sent())).toMatchObject([{ full: false, pieces: [] }]);
      state.held = { run: 9_999_999, rev: 1 };
      yield* pass(1_000);
      sent();
      yield* pass(5_000);
      expect(turnsIn(sent())).toEqual([]);
    }),
  );

  it.effect("sends nothing while the workspace isn't embedded", () =>
    Effect.gen(function* () {
      const { state, begin, sent } = yield* receiver;
      state.on = false;
      begin();
      yield* pass(3_000);
      expect(sent()).toEqual([]);
    }),
  );
});
