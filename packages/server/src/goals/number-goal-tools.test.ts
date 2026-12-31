import { describe, expect, it } from "@effect/vitest";
import type { NumberGoal, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { hasGit } from "../git/test-repo.ts";
import { exitGate } from "../jobs/test-exit-gate.ts";
import { allSent, inServer, sentCount } from "../orchestration/service-kit.ts";
import { completeTurn, waitReal, waitSent, type World } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { lastNumber, measuredBy } from "./measure.ts";
import { makeNumberGoalTools } from "./number-goal-tools.ts";

const GOAL = {
  title: "Lint errors",
  command: "cat errors.txt",
  reads: "output",
  direction: "atMost",
  target: 2,
  tries: 2,
};

const opened = (world: World, mode: "bypassPermissions" | "default" = "bypassPermissions") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const registry = yield* AppToolRegistry;
    const thread = yield* runtimes.create({
      model: { agent: "claude", model: "fake-opus" },
      projectRoot: world.repo,
      checkout: { kind: "main", path: world.repo },
      mode,
    });
    yield* registry.register(yield* makeNumberGoalTools);
    const say = (text: string) => runtimes.send(thread.id, { text });
    yield* say("Get lint errors to 2");
    const session = yield* waitSent(thread.id, 1);
    const call = (name: string, input: unknown) =>
      registry
        .forSession(thread.id, "plain")
        .find((tool) => tool.descriptor.name === name)!
        .run(input);
    const prints = (text: string) => writeFileSync(join(world.repo, "errors.txt"), text);
    return { id: thread.id, call, prints, say, session };
  });

const goalOf = (id: ThreadId) =>
  Effect.gen(function* () {
    return (yield* (yield* ThreadStore).getThread(id)).numberGoal;
  });

const cardsOf = (id: ThreadId) =>
  Effect.gen(function* () {
    const messages = yield* (yield* ThreadStore).listMessages(id);
    return messages.flatMap((message) =>
      message.parts.flatMap((part): NumberGoal[] =>
        part.type === "data-number-goal" ? [part.data] : [],
      ),
    );
  });

describe("reading a number", () => {
  it.each([
    ["Total: 1,204.5 kB\n\n", 1204.5],
    ["3 files\n12 errors, 4 warnings", 4],
    ["-3e2", -300],
    ["coverage 81%", 81],
    ["12\nall done.", undefined],
    ["", undefined],
  ])("takes the last number of the last line of %j", (output, value) => {
    expect(lastNumber(output)).toBe(value);
  });

  it("counts no time for a command that failed, or whose end nobody saw", () => {
    const seconds = { reads: "seconds" } as const;
    expect(measuredBy(seconds, { state: "exited", code: 0, tail: "" }, 61_240)).toEqual({
      kind: "number",
      value: 61.2,
    });
    expect(measuredBy(seconds, { state: "exited", code: 1, tail: "1 failed" }, 900)).toMatchObject({
      kind: "failed",
      tail: "1 failed",
    });
    expect(measuredBy(seconds, { state: "lost", tail: "" }, 900)).toEqual({ kind: "lost" });
  });
});

describe.skipIf(!hasGit || process.platform === "win32")("a goal with a number", () => {
  it.live("measures the start and each try itself, and ends when the target is met", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { id, call, prints } = yield* opened(world);
        prints("9 errors, 9");
        expect(yield* call("set_number_goal", GOAL)).toMatchObject({
          now: "9",
          target: "at most 2",
          tries: "0 of 2 used",
          stand: "open",
        });
        prints("1");
        expect(yield* call("measure_goal", { change: "Removed dead code" })).toMatchObject({
          now: "1",
          before: ["9"],
          stand: "reached",
        });
        expect((yield* goalOf(id))?.readings).toMatchObject([
          { value: 9 },
          { value: 1, change: "Removed dead code" },
        ]);
        expect((yield* cardsOf(id)).map(({ readings }) => readings.length)).toEqual([1, 2]);
        expect((yield* (yield* ThreadStore).getThread(id)).jobs).toEqual([]);
        const after = yield* Effect.flip(call("measure_goal", { change: "More" }));
        expect(after.message).toContain("Reached");
      }),
    ),
  );

  it.live("stops at the last try, and only a new message from the user allows another goal", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { id, call, prints, say, session } = yield* opened(world);
        prints("9");
        yield* call("set_number_goal", GOAL);
        const easier = yield* Effect.flip(call("set_number_goal", { ...GOAL, target: 9 }));
        expect(easier.message).toContain("written nothing since");
        prints("no number here");
        expect(yield* call("measure_goal", { change: "Broke it" })).toMatchObject({
          now: "no number",
          stand: "open",
          problem: expect.stringContaining("no number here"),
        });
        prints("5");
        expect(yield* call("measure_goal", { change: "Fixed it" })).toMatchObject({
          now: "5",
          stand: "spent",
        });
        expect((yield* Effect.flip(call("measure_goal", { change: "More" }))).message).toContain(
          "No tries are left",
        );
        yield* Effect.flip(call("set_number_goal", GOAL));
        yield* completeTurn(session);
        yield* say("Take 2 more tries");
        yield* sentCount(id, 2);
        expect(yield* call("set_number_goal", GOAL)).toMatchObject({ now: "5", stand: "open" });
      }),
    ),
  );

  it.live("sets no goal without a first number", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { id, call } = yield* opened(world);
        const refused = yield* Effect.flip(
          call("set_number_goal", { ...GOAL, command: "echo 4; exit 3" }),
        );
        expect(refused.message).toContain("exited with code 3");
        expect(yield* goalOf(id)).toBeUndefined();
        expect((yield* Effect.flip(call("measure_goal", { change: "x" }))).message).toContain(
          "has no goal",
        );
        expect(yield* cardsOf(id)).toEqual([]);
      }),
    ),
  );

  it.effect("brings a slow command's number to the thread when it ends", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { id, call, session } = yield* opened(world);
        const { port, connected } = yield* exitGate;
        const command = `exec "${process.execPath}" -e 'require("node:net").connect(${port},"127.0.0.1").on("end",()=>{}).resume()'`;
        const calling = yield* Effect.forkScoped(
          call("set_number_goal", {
            title: "Test time",
            command,
            reads: "seconds",
            direction: "atMost",
            target: 60,
          }),
        );
        const socket = yield* Effect.promise(() => connected);
        yield* waitReal(
          "the call to stop waiting",
          TestClock.adjust("10 seconds").pipe(
            Effect.andThen(Effect.sync(() => calling.pollUnsafe() !== undefined)),
          ),
        );
        expect(yield* Fiber.join(calling)).toMatchObject({ state: "measuring" });
        expect((yield* (yield* ThreadStore).getThread(id)).jobs).toMatchObject([
          { state: "running", label: "Test time" },
        ]);
        const busy = yield* Effect.flip(call("measure_goal", { change: "x" }));
        expect(busy.message).toContain("first measurement is running");
        yield* completeTurn(session);
        yield* TestClock.adjust("3 minutes");
        socket.end();
        const [, notice] = yield* sentCount(id, 2);
        expect(notice).toMatch(/Gram measured "Test time": 3 min.*at most 1 min/u);
        const goal = yield* goalOf(id);
        expect(goal?.measuring).toBeUndefined();
        expect(goal?.readings[0]?.value).toBeGreaterThanOrEqual(180);
      }),
    ),
  );

  it.live("asks before it runs a command where the thread's mode asks", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { id, call, prints } = yield* opened(world, "default");
        prints("9");
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const calling = yield* Effect.forkScoped(call("set_number_goal", GOAL));
        const card = yield* waitReal(
          "the card",
          store.listRequests(id).pipe(Effect.map(([first]) => first)),
        );
        expect(JSON.stringify(card)).toContain("cat errors.txt");
        expect(yield* goalOf(id)).toBeUndefined();
        yield* runtimes.respond(
          id,
          card.id,
          { kind: "approval", decision: "deny", scope: "once" },
          card.shown,
        );
        yield* Effect.flip(Fiber.join(calling));
        expect(yield* goalOf(id)).toBeUndefined();
      }),
    ),
  );

  it.live("clears a measurement that a restart cut off, and says so", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { id, call, prints, session } = yield* opened(world);
        prints("9");
        yield* call("set_number_goal", GOAL);
        yield* completeTurn(session);
        const runtimes = yield* ThreadRuntimes;
        yield* runtimes.updateThread(id, (row) => ({
          ...row,
          numberGoal: { ...row.numberGoal!, measuring: { jobId: "cut" } },
        }));
        yield* makeNumberGoalTools;
        yield* sentCount(id, 2);
        expect((yield* allSent(id))[1]).toContain("It used no try");
        expect((yield* goalOf(id))?.measuring).toBeUndefined();
        expect((yield* goalOf(id))?.readings).toHaveLength(1);
      }),
    ),
  );
});
