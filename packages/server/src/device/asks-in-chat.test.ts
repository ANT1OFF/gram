// What the thread shows while a person's computer asks them: an ordinary approval under the call's
// own row, which takes their no from anywhere and nobody's yes.
import { describe, expect, it } from "@effect/vitest";
import {
  type ApprovalRequest,
  MessageId,
  type RequestAnswer,
  type RequestId,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ActingPerson } from "../embedding/person.ts";
import { waitReal } from "../orchestration/test-harness.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer } from "../runtime/test-harness.ts";
import { TAKEN_TO_ASK_AFTER } from "./asks-in-chat.ts";
import {
  ADA,
  BO,
  deviceKey,
  fakeDevice,
  grantFor,
  RAN,
  sentCount,
  setup,
} from "./device-tools.testing.ts";
import { DEVICE_READ_FILE, DEVICE_RUN } from "./tools.ts";

type Answers = Parameters<typeof fakeDevice>[2];
const NO: RequestAnswer = { kind: "approval", decision: "deny", scope: "once" };
const YES: RequestAnswer = { kind: "approval", decision: "allow", scope: "once" };
const RUN = { command: "npm test", reason: "To check the build" };

/** A turn of Ada's message from her Mac, whose requests stay with it until `goOn`. */
const world = (answers: Answers = {}, asks = true, name?: string) =>
  Effect.gen(function* () {
    const goOn = Deferred.makeUnsafe<void>();
    const key = deviceKey();
    const mac = fakeDevice(
      key,
      ADA,
      {
        exec: Stream.concat(
          Stream.fromEffectDrain(Deferred.await(goOn)),
          Stream.fromIterable([{ kind: "started", allowed: "once" }, RAN[3]!]),
        ),
        ...answers,
      },
      ["read", "exec"],
      { ...(asks ? { asks: true } : {}), ...(name === undefined ? {} : { name }) },
    );
    const w = yield* setup([mac.device]);
    yield* w.as(ADA.id).send(grantFor(key, w.thread.id));
    yield* sentCount(w.session, 2);
    const cards = w.store.listRequests(w.thread.id);
    const card = waitReal(
      "the card",
      Effect.map(cards, ([first]) => first),
    );
    const respond = (person: string, answer: RequestAnswer, id: RequestId) =>
      w.runtimes
        .respond(w.thread.id, id, answer)
        .pipe(Effect.provideService(ActingPerson, person), Effect.result);
    const run = (input: Record<string, unknown> = RUN) => w.session.callTool(DEVICE_RUN, input);
    return { ...w, asked: mac.asked, cards, card, goOn, respond, run };
  });

const calls = (asked: ReadonlyArray<{ readonly call: string }>) => asked.map(({ call }) => call);

describe("a request the person's computer asks them about", () => {
  it.live("is an approval of the thread, whose yes counts only there", () =>
    Effect.gen(function* () {
      const w = yield* world();
      const running = yield* w.run().pipe(Effect.forkScoped);
      const card = yield* w.card;
      expect(card).toMatchObject({
        kind: "approval",
        toolName: "mcp__gram__device_run",
        title: "Run a command on your Mac?",
        input: { command: "npm test", folder: "site" },
        description: "To check the build",
        allowWithheld: expect.stringContaining("Allow it on your Mac"),
        scopes: ["once"],
        onDevice: {
          requestId: w.asked[0]!.payload["requestId"],
          place: true,
          person: ADA.id,
          machine: "Mac",
        },
      });
      expect(w.asked[0]!.payload).toMatchObject({ inChat: true });
      for (const person of [ADA.id, BO.id])
        expect(yield* w.respond(person, YES, card.id)).toMatchObject({ _tag: "Failure" });
      expect(yield* w.cards).toHaveLength(1);
      expect(calls(w.asked)).toEqual(["exec"]);

      yield* Deferred.succeed(w.goOn, undefined);
      expect(yield* Fiber.join(running)).toMatchObject({ allowed: "once", exitCode: 0 });
      expect(yield* w.cards).toEqual([]);
      expect(w.sunk.find(({ type }) => type === "device.answered")?.data).toMatchObject({
        allowed: true,
        as: "once",
      });
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("takes the person's no from the thread, and has the computer stop asking", () =>
    Effect.gen(function* () {
      const w = yield* world();
      const running = yield* w.run().pipe(Effect.forkScoped);
      const { id } = yield* w.card;
      expect(yield* w.respond(BO.id, NO, id)).toMatchObject({ _tag: "Failure" });
      expect(calls(w.asked)).toEqual(["exec"]);
      expect(yield* w.respond(ADA.id, NO, id)).toMatchObject({ _tag: "Success" });
      expect(yield* Fiber.join(running)).toMatchObject({ refused: "not-allowed-by-person" });
      expect(calls(w.asked)).toEqual(["exec", "cancel"]);
      expect(yield* w.run()).toMatchObject({ refused: "not-allowed-by-person" });
      expect(calls(w.asked)).toEqual(["exec", "cancel"]);
      expect(yield* w.turns.current(w.thread.id)).toBeDefined();
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("shows nothing where the computer asks nobody", () =>
    Effect.gen(function* () {
      const w = yield* world({ asking: Effect.succeed(false) });
      const running = yield* w.run().pipe(Effect.forkScoped);
      yield* Effect.sleep("50 millis");
      expect(yield* w.cards).toEqual([]);
      yield* Deferred.succeed(w.goOn, undefined);
      expect(yield* Fiber.join(running)).toMatchObject({ exitCode: 0 });
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("goes with a computer that went offline", () =>
    Effect.gen(function* () {
      const gone = Deferred.makeUnsafe<void>();
      const w = yield* world({
        exec: Stream.fromEffectDrain(Deferred.await(gone)),
      });
      const running = yield* w.run().pipe(Effect.forkScoped);
      yield* w.card;
      yield* Deferred.succeed(gone, undefined);
      expect(yield* Fiber.join(running)).toMatchObject({ refused: "away" });
      expect(yield* w.cards).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("goes with its turn", () =>
    Effect.gen(function* () {
      const w = yield* world();
      const cut = yield* w.run().pipe(Effect.forkScoped);
      yield* w.card;
      yield* w.session.completeTurn();
      expect(yield* Fiber.join(cut)).toMatchObject({ refused: "turn-changed" });
      expect(yield* w.cards).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("is placed under its own call's row, also with two alike", () =>
    Effect.gen(function* () {
      const w = yield* world();
      const messageId = MessageId.make("m-calls");
      yield* w.session.emit({
        type: "chunk",
        messageId,
        chunk: { type: "start", messageId, messageMetadata: { agent: "claude" } },
      });
      const say = (toolCallId: string, input: unknown) =>
        w.session.emit({
          type: "chunk",
          messageId,
          chunk: {
            type: "tool-input-available",
            toolCallId,
            toolName: "mcp__gram__device_run",
            input,
            dynamic: true,
          },
        });
      yield* say("call-other", { ...RUN, command: "ls" });
      yield* say("call-1", RUN);
      yield* say("call-2", RUN);
      yield* w.run().pipe(Effect.forkScoped);
      yield* w.run().pipe(Effect.forkScoped);
      const placed = yield* waitReal(
        "both cards",
        Effect.map(w.cards, (all) => all.length === 2 && all.map(({ toolUseId }) => toolUseId)),
      );
      expect([...placed].toSorted()).toEqual(["call-1", "call-2"]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live.each(["folder", "cwd"])("tells calls with one command apart by their %s", (field) =>
    Effect.gen(function* () {
      const w = yield* world();
      const messageId = MessageId.make("m-calls");
      yield* w.session.emit({
        type: "chunk",
        messageId,
        chunk: { type: "start", messageId, messageMetadata: { agent: "claude" } },
      });
      const asked = field === "cwd" ? { ...RUN, cwd: "b" } : { ...RUN, folder: "site" };
      for (const [toolCallId, input] of [
        ["call-a", field === "cwd" ? { ...RUN, cwd: "a" } : RUN],
        ["call-b", asked],
      ] as const)
        yield* w.session.emit({
          type: "chunk",
          messageId,
          chunk: {
            type: "tool-input-available",
            toolCallId,
            toolName: "mcp__gram__device_run",
            input,
            dynamic: true,
          },
        });
      yield* w.run(asked).pipe(Effect.forkScoped);
      expect((yield* w.card).toolUseId).toBe("call-b");
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("tells reads of one path apart by their folder", () =>
    Effect.gen(function* () {
      const w = yield* world({ read: Effect.never });
      const messageId = MessageId.make("m-calls");
      yield* w.session.emit({
        type: "chunk",
        messageId,
        chunk: { type: "start", messageId, messageMetadata: { agent: "claude" } },
      });
      const read = { path: "README.md", folder: "site" };
      for (const [toolCallId, input] of [
        ["call-a", { path: "README.md" }],
        ["call-b", read],
      ] as const)
        yield* w.session.emit({
          type: "chunk",
          messageId,
          chunk: {
            type: "tool-input-available",
            toolCallId,
            toolName: "mcp__gram__device_read_file",
            input,
            dynamic: true,
          },
        });
      yield* w.session.callTool(DEVICE_READ_FILE, read).pipe(Effect.forkScoped);
      expect((yield* w.card).toolUseId).toBe("call-b");
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("names the computer that asks, where its app says what it is called", () =>
    Effect.gen(function* () {
      const w = yield* world({}, true, "Studio\u202e");
      yield* w.run().pipe(Effect.forkScoped);
      const card = yield* w.card;
      const name = expect.stringMatching(/^Studio[^\u202e]+$/);
      expect(card).toMatchObject({ onDevice: { machine: "Mac", name } });
      // Everyone who may read the thread, and the person's own app, are given these words.
      const { onDevice: _named, ...forAnyone } = card as ApprovalRequest;
      expect(JSON.stringify(forAnyone)).not.toContain("Studio");
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );
});

describe("a computer whose app is older than that", () => {
  it.effect("is taken to ask once it hasn't answered for a while, and keeps its own card", () =>
    Effect.gen(function* () {
      const w = yield* world({}, false);
      const running = yield* w.run().pipe(Effect.forkScoped);
      yield* TestClock.adjust("2900 millis");
      expect(yield* w.cards).toEqual([]);
      yield* TestClock.adjust(TAKEN_TO_ASK_AFTER);
      expect(yield* w.card).toMatchObject({ onDevice: { place: false } });
      expect(w.asked[0]!.payload).not.toHaveProperty("inChat");
      yield* Deferred.succeed(w.goOn, undefined);
      expect(yield* Fiber.join(running)).toMatchObject({ exitCode: 0 });
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("shows nothing for a read it answers at once", () =>
    Effect.gen(function* () {
      const w = yield* world({}, false);
      expect(yield* w.session.callTool(DEVICE_READ_FILE, { path: "README.md" })).toMatchObject({
        text: "hello",
      });
      expect(yield* w.cards).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );
});
